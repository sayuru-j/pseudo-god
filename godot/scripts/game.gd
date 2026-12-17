extends Node

const UiFactory = preload("res://scripts/game_ui.gd")
const GameAudio = preload("res://scripts/game_audio.gd")
const Hud = preload("res://scripts/game_hud.gd")
const Editor = preload("res://scripts/map_editor.gd")
const Recorder = preload("res://scripts/cinematic.gd")
const AUTO_SAVE := "user://island-autosave.json"
const SETTINGS := "user://settings.json"
const STORY_ROOT := "res://assets/stories/"
const SPEEDS := [1.0, 2.0, 10.0, 50.0, 200.0]
const WEATHER := ["auto", "clear", "cloudy", "rain", "thunder", "storm"]
const DEFAULT_SETTINGS := {
	"mute": false, "quality": 2, "shadows": true, "fog": true, "bloom": true, "depth_of_field": true,
	"wind": 0.5, "weather": "auto", "sight": false, "collision": false, "details": false,
}

@onready var simulation: Node = $Simulation
@onready var island: Node3D = $Island
@onready var layer: CanvasLayer = $Interface

var ui := UiFactory.new()
var audio := GameAudio.new()
var hud: Control
var editor: Control
var recorder: Node
var root_ui: Control
var modal: Control
var settings := DEFAULT_SETTINGS.duplicate()
var mode := "menu"
var screen := ""
var state: Dictionary = {}
var launch: Dictionary = {}
var genesis: Dictionary = {}
var chronicle: Array = []
var speed := 1.0
var time_paused := false
var ready_to_play := false
var input_target := Vector2(-1, -1)
var sprint_target := false
var god_tool := ""
var flags: Dictionary = {}

var _minute_acc := 0.0
var _autosave_hour := -1
var _dialogue: Dictionary = {}
var _dialogue_queue: Array[Dictionary] = []
var _dialogue_elapsed := 0.0
var _dialogue_length := 0.0
var _dialogue_shown := false
var _episode_pose := ""
var _touches: Dictionary = {}
var _last_tap := -1000
var _message_time := 0.0
var _story_title := ""
var _menu_seed := 69
var _pan_active := false
var _system_status: Label
var _item_label: Label
var _item_label_time := 0.0


func _ready() -> void:
	add_child(audio)
	root_ui = Control.new()
	root_ui.theme = ui.theme
	root_ui.set_anchors_and_offsets_preset(Control.PRESET_FULL_RECT)
	root_ui.mouse_filter = Control.MOUSE_FILTER_IGNORE
	layer.add_child(root_ui)
	hud = Hud.new()
	hud.setup(self)
	ui.fill(root_ui, hud)
	editor = Editor.new()
	editor.setup(self)
	ui.fill(root_ui, editor)
	recorder = Recorder.new()
	recorder.setup(self)
	add_child(recorder)
	_system_status = ui.label("", 21)
	_system_status.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_system_status.add_theme_color_override("font_shadow_color", Color.BLACK)
	_system_status.add_theme_constant_override("shadow_offset_y", 2)
	root_ui.add_child(_system_status)
	_system_status.set_anchors_and_offsets_preset(Control.PRESET_CENTER_BOTTOM)
	_system_status.position.y -= 76
	_item_label = ui.label("", 21)
	_item_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_RIGHT
	_item_label.add_theme_color_override("font_shadow_color", Color.BLACK)
	_item_label.add_theme_constant_override("shadow_offset_y", 2)
	root_ui.add_child(_item_label)
	_item_label.set_anchors_and_offsets_preset(Control.PRESET_TOP_RIGHT)
	_item_label.hide()
	var stored: Variant = read_json(SETTINGS)
	if stored is Dictionary:
		settings.merge(stored, true)
	for argument in OS.get_cmdline_user_args():
		var pair := argument.trim_prefix("--").split("=", true, 1)
		flags[pair[0]] = pair[1] if pair.size() > 1 else true
	settings.sight = flags.has("debugSight") or settings.sight
	settings.collision = flags.has("debugCollision") or settings.collision
	settings.details = flags.has("debugLoco") or settings.details
	apply_settings()
	if flags.has("selftest"):
		call_deferred("_run_selftest")
		return
	if flags.has("smoke"):
		call_deferred("_run_smoke")
		return
	_boot.call_deferred()


func _boot() -> void:
	if flags.has("time"):
		var parts := str(flags.time).split(":")
		var hour := parts[0].to_float()
		if parts.size() == 2:
			hour += parts[1].to_float() / 60.0
		island.light_hour = fposmod(hour, 24.0)
	if flags.has("story"):
		open_story(str(flags.story), not flags.has("noIntro"))
	elif flags.has("play"):
		start_session({"mode": "manual"})
	elif flags.has("seed"):
		start_session({"mode": "adventure", "seed": int(flags.seed)})
	else:
		show_title(true)
	if flags.has("rec"):
		recorder.open()


func call_sim(action: String, payload := {}, silent := false) -> Dictionary:
	var answer: Variant = JSON.parse_string(simulation.dispatch(action, JSON.stringify(payload, "", false, true)))
	if answer is not Dictionary:
		answer = {"error": "The simulation returned an invalid response."}
	if answer.has("error") and not silent:
		notice(str(answer.error), 8.0)
	return answer


func read_json(path: String) -> Variant:
	if not FileAccess.file_exists(path):
		return null
	return JSON.parse_string(FileAccess.get_file_as_string(path))


func write_json(path: String, value: Variant) -> bool:
	var file := FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		notice("Could not write %s" % path.get_file())
		return false
	file.store_string(JSON.stringify(value, "  ", true, true) + "\n")
	var ok := file.get_error() == OK
	file.close()
	return ok


func select_file(title: String, file_mode: int, extension: String, callback: Callable, filename := "") -> void:
	var dialog := FileDialog.new()
	dialog.title = title
	dialog.access = FileDialog.ACCESS_FILESYSTEM
	dialog.file_mode = file_mode
	dialog.use_native_dialog = DisplayServer.get_name() != "headless"
	dialog.add_filter(extension)
	dialog.current_file = filename
	dialog.current_dir = OS.get_system_dir(OS.SYSTEM_DIR_DOCUMENTS)
	dialog.file_selected.connect(func(path: String):
		callback.call(path)
		dialog.queue_free())
	dialog.dir_selected.connect(func(path: String):
		callback.call(path)
		dialog.queue_free())
	dialog.canceled.connect(dialog.queue_free)
	add_child(dialog)
	dialog.popup_centered_ratio(0.65)


func show_title(load_backdrop := false) -> void:
	if mode != "menu" and mode != "editor":
		write_autosave()
	mode = "menu"
	ready_to_play = false
	_cancel_dialogue()
	hud.hide()
	editor.hide()
	audio.scene_mode("menu")
	island.show_avatar = false
	island.follow = false
	island.orbit = true
	if load_backdrop or island.world_size == 0:
		var preview := call_sim("start", {"mode": "adventure", "seed": 69})
		if not preview.has("error"):
			state = preview.state
			island.set_grid(preview.grid, true)
			island.focus += Vector3(6, -0.5, 6)
			island.zoom = 21.0
			island.heading = deg_to_rad(38)
			island.pitch = deg_to_rad(27.0)
			island._update_camera(0, true)
	else:
		island.zoom = maxf(island.zoom, 25.0)
	_title_menu()


func start_session(options: Dictionary, keep_view := false, introduce := false) -> bool:
	var response := call_sim("start", options)
	if response.has("error"):
		return false
	_cancel_dialogue()
	close_modal()
	mode = String(options.mode)
	launch = options.duplicate(true)
	launch.erase("save")
	launch.erase("manual")
	_story_title = String(options.get("title", options.get("id", "")))
	speed = 10.0 if flags.has("fast") else float(response.get("speed", 1.0))
	genesis = response.get("genesis", {})
	chronicle = response.get("log", []).duplicate()
	ready_to_play = true
	time_paused = false
	_minute_acc = 0.0
	_autosave_hour = -1
	input_target = Vector2(-1, -1)
	sprint_target = false
	god_tool = ""
	island.orbit = false
	island.show_avatar = true
	island.follow = true
	island.force_animation("")
	island.mark_tile(Vector2i(-1, -1), true)
	island.mark_tile(Vector2i(-1, -1))
	if not keep_view:
		island.zoom = 12.0 if mode == "story" else 14.0
		island.heading = deg_to_rad(-121.0 if mode == "manual" else 39.0)
		island.pitch = deg_to_rad(25.0 if mode == "manual" else 32.0)
	state = response.state
	island.set_grid(response.grid, not keep_view)
	editor.hide()
	hud.start(mode, _story_title)
	hud.show()
	audio.scene_mode(mode)
	if introduce and not genesis.is_empty():
		_show_genesis()
	for event in response.get("events", []):
		_present_event(event, false)
	return true


func open_story(id: String, introduce := true) -> void:
	if id.is_empty() or id.contains("/") or id.contains("\\") or id in [".", ".."]:
		notice("Select a story pack.")
		return
	var folder := STORY_ROOT + id + "/"
	var pack := {"mode": "story", "id": id, "map": read_json(folder + "map.json"), "timeline": read_json(folder + "timeline.json"), "genesis": read_json(folder + "genesis.json")}
	for item in _stories():
		if item.id == id:
			pack.title = item.title
			break
	start_session(pack, false, introduce)


func _stories() -> Array:
	var catalog: Variant = read_json(STORY_ROOT + "index.json")
	return catalog if catalog is Array else []


func _process(dt: float) -> void:
	if _item_label_time > 0:
		_item_label_time -= dt
		if _item_label_time <= 0:
			_item_label.hide()
	if _message_time > 0:
		_message_time -= dt
		if _message_time <= 0:
			_system_status.hide()
	if state.is_empty():
		return
	if recorder.active:
		return
	var blocking := not screen.is_empty() and screen != "title"
	if ready_to_play and not blocking and mode != "editor":
		advance(dt, speed, true, not flags.has("noAutosave"))
	elif mode == "menu" or mode == "editor":
		island.update_view(state, dt, true)
	else:
		island.update_view(state, dt, false)
	audio.update_conditions(float(state.hours), island.weather_rain.emitting, blocking and screen != "genesis")
	if ready_to_play and not blocking and mode != "editor" and not time_paused:
		audio.update_actor(str(state.action), state.get("sprint", false))
	if hud.visible:
		hud.update_state(state)


func advance(dt: float, rate: float, allow_dialogue := true, save_automatically := false) -> void:
	if mode == "menu" or mode == "editor" or state.is_empty():
		island.update_view(state, dt, true)
		return
	if not _dialogue.is_empty() or not _dialogue_queue.is_empty():
		if allow_dialogue:
			_tick_dialogue(dt)
		else:
			_cancel_dialogue()
	elif (not time_paused or recorder.active) and state.alive and not state.ended:
		if mode == "manual":
			_manual_step(dt, rate)
		else:
			_minute_acc += dt * rate
			var count := mini(floori(_minute_acc + 0.000001), 240)
			if count > 0:
				var reply := call_sim("step", {"count": count, "dialogue": allow_dialogue})
				if reply.has("stepped"):
					_minute_acc -= int(reply.stepped)
					apply_reply(reply, allow_dialogue)
					if not _dialogue_queue.is_empty():
						_minute_acc = 0.0
	var visual_rate := 1.0 if mode == "manual" else minf(rate, 30.0)
	island.update_view(state, dt, not time_paused or recorder.active or not _dialogue.is_empty(), visual_rate)
	if save_automatically and state.alive and floori(float(state.hours)) != _autosave_hour:
		_autosave_hour = floori(float(state.hours))
		write_autosave()


func _manual_step(dt: float, rate: float) -> void:
	var input := Vector2.ZERO
	if not _text_is_focused():
		input.x = float(Input.is_physical_key_pressed(KEY_D)) - float(Input.is_physical_key_pressed(KEY_A))
		input.y = float(Input.is_physical_key_pressed(KEY_W)) - float(Input.is_physical_key_pressed(KEY_S))
	var direction: Vector2 = island.camera_direction(input)
	if input != Vector2.ZERO:
		input_target = Vector2(-1, -1)
		island.mark_tile(Vector2i(-1, -1))
	elif input_target.x >= -0.49 and input_target.y >= -0.49:
		direction = input_target - Vector2(float(state.x), float(state.y))
		if direction.length() < 0.18:
			direction = Vector2.ZERO
			input_target = Vector2(-1, -1)
			island.mark_tile(Vector2i(-1, -1))
		else:
			direction = direction.normalized()
	var running := Input.is_physical_key_pressed(KEY_SHIFT) or (input == Vector2.ZERO and sprint_target)
	apply_reply(call_sim("manual", {"dt": dt * rate, "x": direction.x, "y": direction.y, "sprint": running}))


func apply_reply(reply: Dictionary, allow_dialogue := true) -> void:
	if not reply.has("state"):
		return
	state = reply.state
	if reply.has("thought") and allow_dialogue and _dialogue.is_empty():
		hud.show_toast(str(reply.thought.text), float(reply.thought.life), true)
	if reply.has("grid"):
		island.set_grid(reply.grid)
	for event in reply.get("events", []):
		if allow_dialogue or event.kind != "say":
			_present_event(event)


func _present_event(event: Dictionary, add_to_log := true) -> void:
	if (flags.has("debugPing") and event.kind == "godPing") or (flags.has("debugGod") and str(event.kind).begins_with("god")):
		print("[", state.clock, "] ", JSON.stringify(event))
	var text := str(event.get("message", event.get("text", "")))
	var event_clock := _clock_at(float(event.get("atHour", state.hours)))
	if not text.is_empty() and add_to_log:
		chronicle.push_front({"clock": event_clock, "kind": String(event.kind), "text": text})
		if chronicle.size() > 200:
			chronicle.pop_back()
		hud.chronicle_dirty = true
	match String(event.kind):
		"say":
			_dialogue_queue.append(event)
		"godStrike", "lightning":
			if event.has("x"):
				island.flash(Vector2i(int(event.x), int(event.y)))
				audio.effect("sounds/lightning_strike_tree.mp3")
		"godPing":
			if event.has("x"):
				island.mark_tile(Vector2i(int(event.x), int(event.y)))
				audio.effect("sounds/ambience/god_ping_sfx.mp3")
		"godEmpty":
			audio.effect("sounds/bag_empty.mp3")
		"discovery", "ash":
			if not text.is_empty():
				hud.show_toast(text, 3.3)
				audio.effect("sounds/ui/discovery_sfx.mp3")
		"episodeCue":
			if event.has("audio"):
				audio.effect(str(event.audio))
			match String(event.get("label", "")):
				"sit": _episode_pose = "wakeLook"
				"wake": _episode_pose = "wakeStand"
				"releasePose": _episode_pose = ""
				"openBag": hud.show_dock("inventory")
				"closeBag": hud.show_dock("")
				"dawn": audio.effect("sounds/ambience/episode_dawn_call.wav")
				"horizon":
					island.heading = deg_to_rad(165.0)
					island.zoom = 17.0
			if _dialogue.is_empty():
				island.force_animation(_episode_pose, _episode_pose == "feelCold")


func _tick_dialogue(dt: float) -> void:
	if _dialogue.is_empty():
		_dialogue = _dialogue_queue.pop_front()
		_dialogue_elapsed = 0.0
		_dialogue_shown = false
		var voice_stream: AudioStream = audio.stream_for(str(_dialogue.get("audio", "")))
		var voice_duration := voice_stream.get_length() if voice_stream else 0.0
		var delay := float(_dialogue.get("waitUntilDialogueSaysMs", 0)) / 1000.0
		var line_duration := maxf(2.3, voice_duration)
		_dialogue_length = maxf(float(_dialogue.get("animForMs", 0)) / 1000.0, delay + line_duration) + float(_dialogue.get("pauseAfterMs", 0)) / 1000.0
		island.force_animation(str(_dialogue.get("anim", "")), _dialogue.get("animLoop", false))
	_dialogue_elapsed += dt
	if not _dialogue_shown and _dialogue_elapsed >= float(_dialogue.get("waitUntilDialogueSaysMs", 0)) / 1000.0:
		_dialogue_shown = true
		var duration: float = audio.talk(str(_dialogue.get("audio", "")))
		hud.show_toast(str(_dialogue.get("text", "")), maxf(2.3, duration), true)
	if _dialogue_elapsed >= _dialogue_length:
		_dialogue = {}
		island.force_animation(_episode_pose, _episode_pose == "feelCold")


func _cancel_dialogue() -> void:
	_dialogue = {}
	_dialogue_queue.clear()
	_episode_pose = ""
	audio.voice.stop()
	island.force_animation("")


func _clock_at(hours: float) -> String:
	var minute := floori(hours * 60.0 + 0.0001)
	return "Day %d %02d:%02d" % [floori(minute / 1440.0) + 1, floori(fposmod(minute, 1440.0) / 60.0), minute % 60]


func notice(text: String, duration := 3.5) -> void:
	_system_status.text = text
	_system_status.show()
	_system_status.reset_size()
	_system_status.position = Vector2((root_ui.size.x - _system_status.size.x) * 0.5, root_ui.size.y - 68.0)
	_message_time = duration


func close_modal() -> void:
	if is_instance_valid(modal):
		root_ui.remove_child(modal)
		modal.queue_free()
	modal = null
	screen = ""
	if hud and ready_to_play and mode != "editor":
		hud.show()


func make_modal(id: String, title: String, width := 390, dim := true) -> VBoxContainer:
	close_modal()
	screen = id
	modal = Control.new()
	modal.mouse_filter = Control.MOUSE_FILTER_STOP
	ui.fill(root_ui, modal)
	if dim:
		var shade := ColorRect.new()
		shade.color = Color(0.025, 0.037, 0.032, 0.64)
		shade.mouse_filter = Control.MOUSE_FILTER_IGNORE
		ui.fill(modal, shade)
	var center := CenterContainer.new()
	center.mouse_filter = Control.MOUSE_FILTER_IGNORE
	ui.fill(modal, center)
	var content := ui.column(10)
	content.custom_minimum_size.x = width
	center.add_child(ui.panel(content, 25))
	if not title.is_empty():
		var heading := ui.label(title, 34, UiFactory.GOLD, true)
		heading.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
		content.add_child(heading)
	return content


func _title_menu() -> void:
	close_modal()
	screen = "title"
	modal = Control.new()
	ui.fill(root_ui, modal)
	var wash := TextureRect.new()
	var gradient := Gradient.new()
	gradient.colors = PackedColorArray([Color(0.035, 0.051, 0.036, 0.94), Color(0.055, 0.074, 0.050, 0.68), Color(0.04, 0.05, 0.04, 0.04)])
	gradient.offsets = PackedFloat32Array([0, 0.34, 0.87])
	var texture := GradientTexture2D.new()
	texture.gradient = gradient
	texture.width = 1280
	texture.height = 4
	wash.texture = texture
	wash.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	wash.mouse_filter = Control.MOUSE_FILTER_IGNORE
	ui.fill(modal, wash)
	var menu := ui.column(7)
	menu.custom_minimum_size.x = 380
	ui.dock(modal, menu, Control.PRESET_CENTER_LEFT, 66, 0)
	menu.add_child(ui.image("logo.png", Vector2(100, 75)))
	var title := ui.label("Tales of the\nPseudo God", 57, UiFactory.GOLD, true)
	title.add_theme_constant_override("line_spacing", -13)
	menu.add_child(title)
	var rule := HSeparator.new()
	var line := StyleBoxLine.new()
	line.color = Color("958255")
	line.grow_end = -100
	rule.add_theme_stylebox_override("separator", line)
	menu.add_child(rule)
	if FileAccess.file_exists(AUTO_SAVE):
		menu.add_child(_menu_button("Continue", func(): load_save(AUTO_SAVE)))
	menu.add_child(_menu_button("Play (Manual)", func(): start_session({"mode": "manual"})))
	menu.add_child(_menu_button("Play (A.I.)", _story_menu))
	menu.add_child(_menu_button("Map Editor", _editor_menu))
	menu.add_child(_menu_button("Options", show_options))
	menu.add_child(_menu_button("Quit", get_tree().quit))
	var tools := ui.row()
	tools.add_child(ui.button("Load Save…", func(): select_file("Open saved game", FileDialog.FILE_MODE_OPEN_FILE, "*.json ; Saved game", load_save)))
	tools.add_child(ui.button("Recorder", recorder.open))
	menu.add_child(tools)
	var caption := ui.label("WASD  Move     •     Wheel  Zoom     •     R  Recorder", 16, UiFactory.MUTED)
	ui.dock(modal, caption, Control.PRESET_BOTTOM_LEFT, 66, 28)


func _menu_button(text: String, callback: Callable) -> Button:
	var button := ui.button(text, callback)
	button.alignment = HORIZONTAL_ALIGNMENT_LEFT
	button.add_theme_font_size_override("font_size", 27)
	button.custom_minimum_size.y = 37
	button.add_theme_stylebox_override("normal", ui.box(Color(0.13, 0.16, 0.12, 0.29), Color.TRANSPARENT, 3, 10, 2))
	return button


func _story_menu() -> void:
	var content := make_modal("stories", "Play (A.I.)", 460)
	for story in _stories():
		var id := str(story.id)
		content.add_child(ui.button(str(story.title), func(): open_story(id), "", true))
		var description := ui.label(str(story.get("description", "")), 19, UiFactory.MUTED)
		description.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		content.add_child(description)
	content.add_child(HSeparator.new())
	var row := ui.row()
	row.add_child(ui.label("Adventure seed"))
	var seed := ui.spin(0, 4294967295, _menu_seed)
	seed.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	seed.value_changed.connect(func(value: float): _menu_seed = int(value))
	row.add_child(seed)
	row.add_child(ui.button("Random", func(): seed.value = randi()))
	content.add_child(row)
	content.add_child(ui.button("Start Adventure", func(): start_session({"mode": "adventure", "seed": _menu_seed})))
	content.add_child(ui.button("Back", _title_menu))


func _editor_menu() -> void:
	var content := make_modal("editor_menu", "Map Editor", 370)
	var size_row := ui.row()
	size_row.add_child(ui.label("Map size"))
	var extent := ui.spin(16, 128, 48)
	extent.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	size_row.add_child(extent)
	size_row.add_child(ui.button("New Map", func(): editor.open_blank(int(extent.value)), "", true))
	content.add_child(size_row)
	for story in _stories():
		var id := str(story.id)
		content.add_child(ui.button(str(story.title), func(): editor.open_pack(id)))
	content.add_child(ui.button("Import Map…", editor.import_map))
	content.add_child(ui.button("Back", _title_menu))


func apply_settings() -> void:
	audio.set_muted(settings.mute)
	island.configure(settings)


func change_setting(key: String, value: Variant) -> void:
	settings[key] = value
	apply_settings()
	write_json(SETTINGS, settings)


func show_options() -> void:
	var content := make_modal("options", "Options", 390)
	if mode != "menu":
		hud.hide()
	var quality := ui.option(["Off", "Low", "High"], int(settings.quality), func(index: int): change_setting("quality", index))
	var graphics := ui.row()
	graphics.add_child(ui.label("Foliage quality"))
	quality.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	graphics.add_child(quality)
	content.add_child(graphics)
	for pair in [["mute", "Mute audio"], ["shadows", "Shadows"], ["fog", "Distance fog"], ["bloom", "Bloom"], ["depth_of_field", "Depth of field"], ["details", "Simulation details"], ["sight", "Sight overlay"], ["collision", "Collision overlay"]]:
		var key: String = pair[0]
		var check := CheckButton.new()
		check.text = pair[1]
		check.button_pressed = settings[key]
		check.toggled.connect(func(value: bool): change_setting(key, value))
		content.add_child(check)
	var wind_row := ui.row()
	wind_row.add_child(ui.label("Wind"))
	var wind := HSlider.new()
	wind.max_value = 1.0
	wind.step = 0.05
	wind.value = float(settings.wind)
	wind.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	wind.value_changed.connect(func(value: float): change_setting("wind", value))
	wind_row.add_child(wind)
	content.add_child(wind_row)
	content.add_child(ui.button("Back", func():
		if mode == "menu": _title_menu()
		else: close_modal()))


func show_pause() -> void:
	var content := make_modal("pause", "Paused", 300)
	hud.hide()
	content.add_child(ui.button("Resume", close_modal, "", true))
	if editor.testing:
		content.add_child(ui.button("Back to Map Editor", editor.return_to_editor))
	elif mode != "editor":
		content.add_child(ui.button("Restart", func(): start_session(launch, false, mode == "story")))
		content.add_child(ui.button("Save Game…", export_save))
	content.add_child(ui.button("Options", show_options))
	content.add_child(ui.button("Main Menu", show_title))


func _show_genesis() -> void:
	var content := make_modal("genesis", "Genesis", 510)
	var line := ui.label(str(genesis.get("line", "")), 26, UiFactory.PARCHMENT, true)
	line.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	content.add_child(line)
	for item in genesis.get("gifts", []):
		var row := ui.row(12)
		if str(item.get("icon", "")).begins_with("ui/") and ResourceLoader.exists("res://assets/" + item.icon):
			row.add_child(ui.image(str(item.icon).trim_prefix("ui/"), Vector2(36, 36)))
		row.add_child(ui.label("%s   %s" % [item.label, item.desc], 19))
		content.add_child(row)
	content.add_child(ui.button("Begin", func(): audio.voice.stop(); close_modal(), "", true))
	audio.talk(str(genesis.get("audio", "")))


func _save_envelope() -> Dictionary:
	var reply := call_sim("save", {"speed": speed})
	if not reply.has("save"):
		return {}
	return {"format": "totpg-godot-v1", "mode": mode, "launch": launch, "save": reply.save, "manual": reply.get("manual"), "chronicle": chronicle}


func write_autosave() -> void:
	if not ready_to_play or state.is_empty() or mode in ["editor", "menu"] or editor.testing or not state.alive or flags.has("noAutosave"):
		return
	var envelope := _save_envelope()
	if not envelope.is_empty():
		var temporary := AUTO_SAVE + ".tmp"
		if write_json(temporary, envelope):
			var error := DirAccess.rename_absolute(ProjectSettings.globalize_path(temporary), ProjectSettings.globalize_path(AUTO_SAVE))
			if error != OK:
				notice("Could not replace the autosave.")


func export_save() -> void:
	select_file("Save game", FileDialog.FILE_MODE_SAVE_FILE, "*.json ; Saved game", func(path: String):
		var envelope := _save_envelope()
		if not envelope.is_empty() and write_json(path, envelope):
			notice("Saved %s" % path.get_file()), "tales-of-the-pseudo-god.json")


func load_save(path: String) -> void:
	var data: Variant = read_json(path)
	if not data is Dictionary:
		notice("The save file could not be read.")
		return
	var saved: Variant = data.get("save", data)
	if not saved is Dictionary:
		notice("The save file has an invalid game state.")
		return
	var options: Variant = data.get("launch", {"mode": "adventure", "seed": int(saved.get("seed", 69))})
	if not options is Dictionary or options.get("mode") not in ["manual", "adventure", "story"]:
		notice("The save file does not specify a supported play mode.")
		return
	if options.get("mode") != "story":
		options = options.duplicate(true)
		options.save = JSON.stringify(saved, "", false, true)
		if data.get("manual") is Dictionary:
			options.manual = data.manual
	if not start_session(options):
		return
	if mode == "story":
		seek_to(float(saved.gameHours))
		_cancel_dialogue()
	speed = float(saved.get("speed", 1.0))
	chronicle = data.get("chronicle", saved.get("log", [])).duplicate()
	hud.chronicle_dirty = true


func seek_to(hours: float) -> void:
	if mode == "manual" or mode == "menu" or mode == "editor":
		return
	while state.alive and not state.ended and float(state.hours) + 0.000001 < hours:
		var count := clampi(roundi((hours - float(state.hours)) * 60.0), 1, 720)
		var response := call_sim("step", {"count": count, "dialogue": false})
		if int(response.get("stepped", 0)) == 0:
			break
		state = response.state
	var snapshot := call_sim("snapshot")
	if snapshot.has("state"):
		chronicle = snapshot.log.duplicate()
		apply_reply(snapshot, false)
		island.avatar.position = island.tile_position(float(state.x), float(state.y))
		hud.chronicle_dirty = true


func interact(kind: String, index := -1) -> void:
	if mode == "manual" and screen.is_empty():
		if kind == "skip":
			if not time_paused:
				apply_reply(call_sim("manual", {"dt": 30}))
		else:
			apply_reply(call_sim("interact", {"kind": kind, "index": index}))


func _text_is_focused() -> bool:
	var focus := get_viewport().gui_get_focus_owner()
	return focus is LineEdit or focus is TextEdit


func _input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo and event.keycode == KEY_TAB:
		if mode == "manual" and screen.is_empty() and not _text_is_focused():
			island.follow = true
			get_viewport().set_input_as_handled()


func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		if _shortcut(event):
			get_viewport().set_input_as_handled()
			return
	if mode == "menu" or (not screen.is_empty() and not recorder.active):
		return
	if event is InputEventMouseButton:
		_mouse_button(event)
	elif event is InputEventMouseMotion:
		if (_pan_active and event.shift_pressed) or (mode != "manual" and event.button_mask & MOUSE_BUTTON_MASK_RIGHT):
			island.turn(event.relative)
		elif _pan_active or (mode == "editor" and Input.is_physical_key_pressed(KEY_SPACE) and event.button_mask & MOUSE_BUTTON_MASK_LEFT):
			island.pan(event.relative)
		elif mode == "editor" and editor.painting:
			editor.paint_at(_nearest_tile(event.position))
	elif event is InputEventScreenTouch:
		if event.pressed:
			_touches[event.index] = event.position
		else:
			if mode == "manual" and _touches.size() == 1 and _touches.has(event.index) and Vector2(_touches[event.index]).distance_to(event.position) < 22:
				var now := Time.get_ticks_msec()
				_set_destination(event.position, now - _last_tap < 330)
				_last_tap = now
			_touches.erase(event.index)
	elif event is InputEventScreenDrag and _touches.size() == 2 and _touches.has(event.index):
		var other: Vector2 = _touches[1 - event.index] if _touches.has(1 - event.index) else event.position
		var before := other.distance_to(_touches[event.index])
		island.zoom = clampf(island.zoom * maxf(0.7, before / maxf(1, other.distance_to(event.position))), 4, 35 if mode == "manual" else 170)
		_touches[event.index] = event.position
	elif event is InputEventMagnifyGesture:
		island.zoom = clampf(island.zoom / event.factor, 4, 35 if mode == "manual" else 170)


func _shortcut(event: InputEventKey) -> bool:
	if event.keycode == KEY_ESCAPE:
		if recorder.active:
			recorder.stop()
		elif screen == "title":
			return false
		elif not screen.is_empty():
			if mode == "menu": _title_menu()
			else: close_modal()
		elif is_instance_valid(hud) and hud.dock_name != "":
			hud.show_dock("")
		else:
			show_pause()
		return true
	if _text_is_focused():
		return false
	if event.physical_keycode == KEY_R and not event.ctrl_pressed:
		if mode != "editor" and not recorder.active:
			recorder.open()
			return true
	if not screen.is_empty():
		return false
	if mode == "editor":
		return editor.editor_key(event)
	match event.physical_keycode:
		KEY_B: hud.toggle_dock("inventory")
		KEY_C: hud.toggle_dock("chronicle")
		KEY_G: hud.toggle_dock("chat")
		KEY_F: island.follow = true
		KEY_Q: island.turn(Vector2(-35, 0))
		KEY_E:
			if mode == "manual": interact("drink" if state.get("drink") else "pick")
			else: island.turn(Vector2(35, 0))
		KEY_SPACE: time_paused = not time_paused
		KEY_1, KEY_2, KEY_3, KEY_4, KEY_5:
			if mode != "manual": speed = SPEEDS[event.physical_keycode - KEY_1]
		_: return false
	return true


func _mouse_button(event: InputEventMouseButton) -> void:
	if event.button_index == MOUSE_BUTTON_MIDDLE:
		_pan_active = event.pressed
		return
	if not event.pressed:
		if mode == "editor" and event.button_index == MOUSE_BUTTON_LEFT:
			editor.end_stroke()
		return
	if event.button_index in [MOUSE_BUTTON_WHEEL_UP, MOUSE_BUTTON_WHEEL_DOWN]:
		island.zoom = clampf(island.zoom * (0.89 if event.button_index == MOUSE_BUTTON_WHEEL_UP else 1.12), 4.0, 35.0 if mode == "manual" else 170.0)
	elif event.button_index == MOUSE_BUTTON_RIGHT and mode == "manual":
		_set_destination(event.position, event.double_click)
	elif event.button_index == MOUSE_BUTTON_LEFT:
		var tile := _nearest_tile(event.position)
		if tile.x < 0:
			return
		if mode == "editor":
			if not Input.is_physical_key_pressed(KEY_SPACE):
				editor.begin_stroke(tile)
		elif not god_tool.is_empty() and mode == "adventure":
			var response := call_sim(god_tool, {"x": tile.x, "y": tile.y})
			apply_reply(response)
			if god_tool == "ping" and not response.get("ok", false):
				notice("Choose an unoccupied, walkable tile for the spring.")
			god_tool = ""
		else:
			var tile_name: String = Editor.TILE_NAMES[island.tile_code(tile.x, tile.y) % 12]
			_item_label.text = "%s   (%d, %d)" % [tile_name, tile.x, tile.y]
			_item_label.reset_size()
			_item_label.position = Vector2(root_ui.size.x - _item_label.size.x - 20, 20)
			_item_label.show()
			_item_label_time = 2.0


func _nearest_tile(screen_position: Vector2) -> Vector2i:
	return Vector2i(island.pick_ground(screen_position).round())


func _set_destination(screen_position: Vector2, sprint: bool) -> void:
	input_target = island.pick_ground(screen_position)
	sprint_target = sprint
	island.mark_tile(Vector2i(input_target.round()))


func _notification(what: int) -> void:
	if what == NOTIFICATION_WM_CLOSE_REQUEST and is_node_ready():
		write_autosave()
		if recorder.active:
			recorder.stop()
		get_tree().quit()


func _run_selftest() -> void:
	var test := call_sim("selftest.begin")
	var phase := ""
	while not test.has("error") and not test.get("done", false):
		test = call_sim("selftest.step")
		var next := str(test.get("phase", ""))
		if not next.is_empty() and next != phase:
			phase = next
			print("Replay check · %s" % phase)
		await get_tree().process_frame
	print(test.get("message", test.get("error", "Self-test failed")))
	get_tree().quit(0 if test.get("pass", false) else 1)


func _run_smoke() -> void:
	var smoke := preload("res://scripts/smoke.gd").new()
	await smoke.run(self)
