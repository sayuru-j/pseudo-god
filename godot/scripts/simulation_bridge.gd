extends Node

var _runtime: RefCounted
var _initialization_error := ""


func dispatch(action: String, payload: String) -> String:
	if not _initialization_error.is_empty():
		return _initialization_error
	if _runtime == null:
		if not ClassDB.class_exists("IslandSimulation"):
			_initialization_error = JSON.stringify({"error": "The IslandSimulation extension is unavailable on this Godot build or platform."})
			return _initialization_error
		_runtime = ClassDB.instantiate("IslandSimulation")
		var source := FileAccess.get_file_as_string("res://shared/simulation.js")
		_initialization_error = _runtime.call("initialize", source)
		if not _initialization_error.is_empty():
			return _initialization_error
	return _runtime.call("dispatch", action, payload)
