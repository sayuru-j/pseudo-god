#include "gdextension_interface.h"
#include "quickjs.h"
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#if defined(_WIN32)
#define PUBLIC __declspec(dllexport)
#else
#define PUBLIC __attribute__((visibility("default")))
#endif

// A Godot String and StringName each occupy one pointer on 64-bit targets.
typedef uintptr_t GodotString;

typedef struct {
    JSRuntime *runtime;
    JSContext *context;
    JSValue dispatch;
    clock_t deadline;
} Simulation;

static GDExtensionClassLibraryPtr library;
static GDExtensionInterfaceClassdbConstructObject3 construct_object;
static GDExtensionInterfaceObjectSetInstance set_instance;
static GDExtensionInterfaceObjectDestroy destroy_object;
static GDExtensionInterfaceClassdbRegisterExtensionClass6 register_class;
static GDExtensionInterfaceClassdbRegisterExtensionClassMethod register_method;
static GDExtensionInterfaceClassdbUnregisterExtensionClass unregister_class;
static GDExtensionInterfaceStringNameNewWithLatin1Chars name_new;
static GDExtensionInterfaceStringNewWithUtf8Chars string_new;
static GDExtensionInterfaceStringToUtf8Chars string_utf8;
static GDExtensionInterfaceVariantDestroy destroy_variant;
static GDExtensionInterfaceVariantGetType variant_type;
static GDExtensionVariantFromTypeConstructorFunc variant_from_string;
static GDExtensionTypeFromVariantConstructorFunc variant_to_string;
static GDExtensionPtrDestructor destroy_name, destroy_string;
static GodotString class_name, parent_name;

static int timed_out(JSRuntime *runtime, void *data) {
    (void)runtime;
    const Simulation *simulation = data;
    return simulation->deadline != 0 && clock() > simulation->deadline;
}

static char *read_utf8(GDExtensionConstVariantPtr argument) {
    GodotString string;
    variant_to_string(&string, (GDExtensionVariantPtr)argument);
    const GDExtensionInt length = string_utf8(&string, NULL, 0);
    char *text = malloc((size_t)length + 1);
    if (text) {
        string_utf8(&string, text, length);
        text[length] = '\0';
    }
    destroy_string(&string);
    return text;
}

static void write_result(GDExtensionVariantPtr result, const char *text) {
    GodotString string;
    string_new(&string, text);
    destroy_variant(result);
    variant_from_string(result, &string);
    destroy_string(&string);
}

static void write_exception(JSContext *context, GDExtensionVariantPtr result) {
    JSValue exception = JS_GetException(context);
    JSValue response = JS_NewObject(context);
    const char *message = JS_ToCString(context, exception);
    JS_SetPropertyStr(context, response, "error", JS_NewString(context, message ? message : "Simulation error"));
    JSValue json = JS_JSONStringify(context, response, JS_UNDEFINED, JS_UNDEFINED);
    const char *text = JS_ToCString(context, json);
    write_result(result, text ? text : "{\"error\":\"Simulation error\"}");
    if (text) JS_FreeCString(context, text);
    if (message) JS_FreeCString(context, message);
    JS_FreeValue(context, json);
    JS_FreeValue(context, response);
    JS_FreeValue(context, exception);
}

static GDExtensionObjectPtr create(void *userdata, GDExtensionBool notify) {
    (void)userdata;
    (void)notify;
    GDExtensionObjectPtr object = construct_object(&parent_name);
    if (!object) return NULL;
    Simulation *simulation = calloc(1, sizeof(*simulation));
    if (!simulation) {
        destroy_object(object);
        return NULL;
    }
    simulation->runtime = JS_NewRuntime();
    if (simulation->runtime) {
        JS_SetMemoryLimit(simulation->runtime, 192 * 1024 * 1024);
        JS_SetMaxStackSize(simulation->runtime, 512 * 1024);
        JS_SetInterruptHandler(simulation->runtime, timed_out, simulation);
        simulation->context = JS_NewContext(simulation->runtime);
    }
    simulation->dispatch = JS_UNDEFINED;
    set_instance(object, &class_name, simulation);
    return object;
}

static void release(void *userdata, GDExtensionClassInstancePtr instance) {
    (void)userdata;
    Simulation *simulation = instance;
    if (simulation->context) {
        JS_FreeValue(simulation->context, simulation->dispatch);
        JS_FreeContext(simulation->context);
    }
    if (simulation->runtime) JS_FreeRuntime(simulation->runtime);
    free(simulation);
}

static void call(void *method, GDExtensionClassInstancePtr instance,
        const GDExtensionConstVariantPtr *arguments, GDExtensionInt count,
        GDExtensionVariantPtr result, GDExtensionCallError *error) {
    const int initializing = method == NULL;
    const int expected = initializing ? 1 : 2;
    error->error = GDEXTENSION_CALL_OK;
    if (count != expected) {
        error->error = count < expected ? GDEXTENSION_CALL_ERROR_TOO_FEW_ARGUMENTS : GDEXTENSION_CALL_ERROR_TOO_MANY_ARGUMENTS;
        error->expected = expected;
        return;
    }
    for (int i = 0; i < expected; i++) {
        if (variant_type(arguments[i]) != GDEXTENSION_VARIANT_TYPE_STRING) {
            error->error = GDEXTENSION_CALL_ERROR_INVALID_ARGUMENT;
            error->argument = i;
            error->expected = GDEXTENSION_VARIANT_TYPE_STRING;
            return;
        }
    }

    Simulation *simulation = instance;
    JSContext *context = simulation->context;
    if (!context) {
        write_result(result, "{\"error\":\"Unable to start the simulation runtime\"}");
        return;
    }
    if (initializing) {
        char *source = read_utf8(arguments[0]);
        if (!source) {
            write_result(result, "{\"error\":\"Unable to read the simulation bundle\"}");
            return;
        }
        simulation->deadline = clock() + 30 * CLOCKS_PER_SEC;
        JSValue evaluated = JS_Eval(context, source, strlen(source), "simulation.js", JS_EVAL_TYPE_GLOBAL);
        simulation->deadline = 0;
        free(source);
        if (JS_IsException(evaluated)) {
            write_exception(context, result);
            return;
        }
        JS_FreeValue(context, evaluated);
        JSValue global = JS_GetGlobalObject(context);
        JS_FreeValue(context, simulation->dispatch);
        simulation->dispatch = JS_GetPropertyStr(context, global, "dispatchSimulation");
        JS_FreeValue(context, global);
        write_result(result, JS_IsFunction(context, simulation->dispatch) ? "" : "{\"error\":\"The simulation bundle has no entry point\"}");
        return;
    }

    if (!JS_IsFunction(context, simulation->dispatch)) {
        write_result(result, "{\"error\":\"The simulation bundle is uninitialized\"}");
        return;
    }
    JSValue js_arguments[2];
    for (int i = 0; i < 2; i++) {
        char *value = read_utf8(arguments[i]);
        js_arguments[i] = JS_NewString(context, value ? value : "");
        free(value);
    }
    simulation->deadline = clock() + 30 * CLOCKS_PER_SEC;
    JSValue answer = JS_Call(context, simulation->dispatch, JS_UNDEFINED, 2, js_arguments);
    simulation->deadline = 0;
    JS_FreeValue(context, js_arguments[0]);
    JS_FreeValue(context, js_arguments[1]);
    if (JS_IsException(answer)) {
        write_exception(context, result);
    } else {
        const char *text = JS_ToCString(context, answer);
        write_result(result, text ? text : "{\"error\":\"Invalid simulation response\"}");
        if (text) JS_FreeCString(context, text);
    }
    JS_FreeValue(context, answer);
}

static void bind_method(const char *identifier, const char *argument, int count) {
    GodotString method_name, empty_name, argument_names[2], hint;
    name_new(&method_name, identifier, 0);
    name_new(&empty_name, "", 0);
    name_new(&argument_names[0], argument, 0);
    name_new(&argument_names[1], "payload", 0);
    string_new(&hint, "");
    GDExtensionPropertyInfo string_property = {
        .type = GDEXTENSION_VARIANT_TYPE_STRING, .name = &empty_name,
        .class_name = &empty_name, .hint_string = &hint, .usage = 6,
    };
    GDExtensionPropertyInfo arguments[2] = { string_property, string_property };
    arguments[0].name = &argument_names[0];
    arguments[1].name = &argument_names[1];
    GDExtensionClassMethodArgumentMetadata metadata[2] = { 0, 0 };
    GDExtensionClassMethodInfo method = {
        .name = &method_name, .method_userdata = count == 1 ? NULL : (void *)&library,
        .call_func = call, .method_flags = GDEXTENSION_METHOD_FLAG_NORMAL,
        .has_return_value = 1, .return_value_info = &string_property,
        .argument_count = (uint32_t)count, .arguments_info = arguments, .arguments_metadata = metadata,
    };
    register_method(library, &class_name, &method);
    destroy_string(&hint);
    destroy_name(&argument_names[1]);
    destroy_name(&argument_names[0]);
    destroy_name(&empty_name);
    destroy_name(&method_name);
}

static void initialize(void *userdata, GDExtensionInitializationLevel level) {
    (void)userdata;
    if (level != GDEXTENSION_INITIALIZATION_SCENE) return;
    name_new(&class_name, "IslandSimulation", 0);
    name_new(&parent_name, "RefCounted", 0);
    const GDExtensionClassCreationInfo6 info = {
        .is_exposed = 1, .create_instance_func = create, .free_instance_func = release,
    };
    register_class(library, &class_name, &parent_name, &info);
    bind_method("initialize", "source", 1);
    bind_method("dispatch", "action", 2);
}

static void deinitialize(void *userdata, GDExtensionInitializationLevel level) {
    (void)userdata;
    if (level != GDEXTENSION_INITIALIZATION_SCENE) return;
    unregister_class(library, &class_name);
    destroy_name(&parent_name);
    destroy_name(&class_name);
}

PUBLIC GDExtensionBool island_simulation_init(GDExtensionInterfaceGetProcAddress get_proc,
        GDExtensionClassLibraryPtr token, GDExtensionInitialization *initialization) {
    library = token;
#define LOAD(variable, type, symbol) variable = (type)get_proc(symbol); if (!variable) return 0
    LOAD(construct_object, GDExtensionInterfaceClassdbConstructObject3, "classdb_construct_object3");
    LOAD(set_instance, GDExtensionInterfaceObjectSetInstance, "object_set_instance");
    LOAD(destroy_object, GDExtensionInterfaceObjectDestroy, "object_destroy");
    LOAD(register_class, GDExtensionInterfaceClassdbRegisterExtensionClass6, "classdb_register_extension_class6");
    LOAD(register_method, GDExtensionInterfaceClassdbRegisterExtensionClassMethod, "classdb_register_extension_class_method");
    LOAD(unregister_class, GDExtensionInterfaceClassdbUnregisterExtensionClass, "classdb_unregister_extension_class");
    LOAD(name_new, GDExtensionInterfaceStringNameNewWithLatin1Chars, "string_name_new_with_latin1_chars");
    LOAD(string_new, GDExtensionInterfaceStringNewWithUtf8Chars, "string_new_with_utf8_chars");
    LOAD(string_utf8, GDExtensionInterfaceStringToUtf8Chars, "string_to_utf8_chars");
    LOAD(destroy_variant, GDExtensionInterfaceVariantDestroy, "variant_destroy");
    LOAD(variant_type, GDExtensionInterfaceVariantGetType, "variant_get_type");
    GDExtensionInterfaceGetVariantFromTypeConstructor from_type;
    GDExtensionInterfaceGetVariantToTypeConstructor to_type;
    GDExtensionInterfaceVariantGetPtrDestructor destructor;
    LOAD(from_type, GDExtensionInterfaceGetVariantFromTypeConstructor, "get_variant_from_type_constructor");
    LOAD(to_type, GDExtensionInterfaceGetVariantToTypeConstructor, "get_variant_to_type_constructor");
    LOAD(destructor, GDExtensionInterfaceVariantGetPtrDestructor, "variant_get_ptr_destructor");
#undef LOAD
    variant_from_string = from_type(GDEXTENSION_VARIANT_TYPE_STRING);
    variant_to_string = to_type(GDEXTENSION_VARIANT_TYPE_STRING);
    destroy_name = destructor(GDEXTENSION_VARIANT_TYPE_STRING_NAME);
    destroy_string = destructor(GDEXTENSION_VARIANT_TYPE_STRING);
    initialization->initialize = initialize;
    initialization->deinitialize = deinitialize;
    initialization->minimum_initialization_level = GDEXTENSION_INITIALIZATION_SCENE;
    initialization->userdata = NULL;
    return 1;
}
