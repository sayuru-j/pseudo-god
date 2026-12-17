extends Node

const AviWriter = preload("res://scripts/avi_writer.gd")
const SIZES := [Vector2i(1280, 720), Vector2i(1920, 1080), Vector2i(2560, 1440), Vector2i(3840, 2160)]
const FPS := [24, 30, 60]
const TAKE_SPEEDS := [1.0, 10.0, 60.0, 120.0, 240.0]
const PART_LIMIT := 1250000000

var active := false
var game: Node
var _take_type: OptionButton
var _resolution: OptionButton
var _fps: OptionButton
var _rate: OptionButton
var _seconds: SpinBox
var _from_day: SpinBox
var _to_day: SpinBox
var _range: CheckButton
var _has_range := false
var _stopped := false
var _frame := 0
var _part := 0
var _writer: RefCounted
var _capture: AudioEffectCapture
var _audio_slot := -1
var _samples := PackedVector2Array()
var _sample_offset := 0
var _view: SubViewport
var _camera: Camera3D


func setup(host: Node) -> void:
	game = host


func open() -> void:
	if active:
		return
	var content: VBoxContainer = game.make_modal("recorder", "Cinematic Recorder", 430)
	if game.mode != "menu":
		game.hud.hide()
	_take_type = game.ui.option(["Still (PNG)", "Scene Only (AVI)", "Full Game (AVI)"], 0, _sync_choices)
	_resolution = game.ui.option(["720p", "1080p", "1440p", "2160p"], 1, Callable())
	_fps = game.ui.option(["24 fps", "30 fps", "60 fps"], 1, Callable())
	_rate = game.ui.option(["1×", "10×", "60×", "120×", "240×"], 0 if game.mode == "manual" else 4, Callable())
	_seconds = game.ui.spin(1, 3600, 15)
	_from_day = game.ui.spin(1, 365, 1)
	_to_day = game.ui.spin(1, 365, 2)
	_range = CheckButton.new()
	_range.text = "Record a day range"
	_range.toggled.connect(func(_enabled: bool): _sync_choices())
	_has_range = game.mode in ["story", "adventure"]
	_range.visible = _has_range
	_add_field(content, "Capture", _take_type)
	_add_field(content, "Resolution", _resolution)
	_add_field(content, "Frame rate", _fps)
	_add_field(content, "Simulation speed", _rate)
	content.add_child(_range)
	_add_field(content, "Duration (seconds)", _seconds)
	_add_field(content, "First day", _from_day)
	_add_field(content, "Last day (inclusive)", _to_day)
	content.add_child(game.ui.button("Choose Output…", _choose_output, "", true))
	content.add_child(game.ui.button("Back", _close))
	_sync_choices()


func _add_field(content: VBoxContainer, title: String, field: Control) -> void:
	var row: HBoxContainer = game.ui.row()
	var name_label: Label = game.ui.label(title, 19)
	name_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(name_label)
	row.add_child(field)
	content.add_child(row)


func _sync_choices(_index := 0) -> void:
	var video := _take_type.selected != 0
	var ranged := video and _has_range and _range.button_pressed
	_range.visible = video and _has_range
	_fps.get_parent().visible = video
	_rate.get_parent().visible = video
	_seconds.get_parent().visible = video and not ranged
	_from_day.get_parent().visible = ranged
	_to_day.get_parent().visible = ranged


func _close() -> void:
	if game.mode == "menu": game._title_menu()
	else: game.close_modal()


func _choose_output() -> void:
	if DisplayServer.get_name() == "headless":
		game.notice("Recording requires a graphical Godot session.")
		return
	if _range.visible and _range.button_pressed and _to_day.value < _from_day.value:
		game.notice("The last day must be on or after the first day.")
		return
	var still := _take_type.selected == 0
	var suffix := "png" if still else "avi"
	var stamp := Time.get_datetime_string_from_system().replace(":", "-")
	game.select_file("Save recording", FileDialog.FILE_MODE_SAVE_FILE, "*.%s" % suffix, func(path: String):
		_capture_take(path, _take_type.selected, SIZES[_resolution.selected], FPS[_fps.selected], TAKE_SPEEDS[_rate.selected], int(_seconds.value), int(_from_day.value) if _range.visible and _range.button_pressed else 0, int(_to_day.value)), "pseudo-god-%s.%s" % [stamp, suffix])


func _capture_take(path: String, kind: int, extent: Vector2i, fps: int, rate: float, seconds: int, from_day: int, to_day: int) -> void:
	if kind > 0 and game.mode not in ["menu", "manual", "story", "adventure"]:
		return
	active = true
	_stopped = false
	_frame = 0
	_part = 0
	var prior_pause: bool = game.time_paused
	var view_state := {"zoom": game.island.zoom, "heading": game.island.heading, "pitch": game.island.pitch, "focus": game.island.focus, "follow": game.island.follow, "orbit": game.island.orbit}
	var full := kind == 2
	game.close_modal()
	if from_day > 0:
		game.start_session(game.launch, true)
		game.seek_to((from_day - 1) * 24.0)
	if game.mode == "menu" and full:
		game._title_menu()
	game.layer.visible = full
	if not full:
		_prepare_view(extent)
	if kind == 0:
		await RenderingServer.frame_post_draw
		var still := _image(false)
		var error := still.save_png(path) if still else ERR_CANT_CREATE
		game.notice("Saved %s" % path.get_file() if error == OK else "Could not save the still.")
	else:
		await _record(path, full, extent, fps, rate, seconds, to_day if from_day > 0 else 0)
	game.layer.visible = true
	if _view != null:
		_view.queue_free()
		_view = null
		_camera = null
	for key in view_state:
		game.island.set(key, view_state[key])
	game.time_paused = true if from_day > 0 else prior_pause
	active = false
	open()
	if _frame > 0:
		game.notice("Saved %d frames in %d AVI part%s." % [_frame, _part, "" if _part == 1 else "s"])


func _prepare_view(extent: Vector2i) -> void:
	_view = SubViewport.new()
	_view.size = extent
	_view.world_3d = game.get_viewport().world_3d
	_view.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	_view.msaa_3d = Viewport.MSAA_2X
	add_child(_view)
	_camera = Camera3D.new()
	_view.add_child(_camera)
	_camera.current = true
	_copy_camera()


func _copy_camera() -> void:
	if _camera == null:
		return
	var source: Camera3D = game.island.camera
	_camera.global_transform = source.global_transform
	_camera.fov = source.fov
	_camera.near = source.near
	_camera.far = source.far


func _image(full: bool) -> Image:
	var viewport: Viewport = game.get_viewport() if full else _view
	return viewport.get_texture().get_image()


func _record(path: String, full: bool, extent: Vector2i, fps: int, rate: float, seconds: int, to_day: int) -> void:
	var sample_rate := roundi(AudioServer.get_mix_rate()) if full else 0
	if full:
		_capture = AudioEffectCapture.new()
		_capture.buffer_length = 1.5
		_audio_slot = AudioServer.get_bus_effect_count(0)
		AudioServer.add_bus_effect(0, _capture)
	_samples.clear()
	_sample_offset = 0
	var end_hour := to_day * 24.0
	var per_part := 18000 if extent.y <= 1080 else (10000 if extent.y <= 1440 else 6000)
	var total := seconds * fps
	var dt := 1.0 / fps
	var started := Time.get_ticks_usec()
	while not _stopped:
		if _writer == null or _writer.position() >= PART_LIMIT or _writer.frames >= per_part:
			_finish_part()
			_part += 1
			_writer = AviWriter.new()
			var output := path if _part == 1 else "%s-part-%03d.avi" % [path.get_basename(), _part]
			if not _writer.open(output, extent.x, extent.y, fps, sample_rate):
				game.notice("Could not write %s." % output.get_file())
				break
		if full:
			while not _stopped and Time.get_ticks_usec() < started + int((_frame + 1) * dt * 1000000):
				await get_tree().process_frame
		if _stopped:
			break
		var simulation_rate := rate
		if to_day > 0:
			simulation_rate = minf(simulation_rate, maxf(0.0, end_hour - float(game.state.hours)) * 60.0 / dt)
		game.advance(dt, simulation_rate, true)
		game.audio.update_conditions(float(game.state.hours), game.island.weather_rain.emitting, false)
		if full and game.hud.visible:
			game.hud.update_state(game.state)
			game.audio.update_actor(str(game.state.action), game.state.get("sprint", false))
		_copy_camera()
		await RenderingServer.frame_post_draw
		var image := _image(full)
		if image == null or image.is_empty():
			break
		if image.get_size() != extent:
			image.resize(extent.x, extent.y, Image.INTERPOLATE_LANCZOS)
		var pcm := _audio_frame(sample_rate, fps) if full else PackedByteArray()
		if not _writer.add_frame(image.save_jpg_to_buffer(0.87), pcm):
			break
		_frame += 1
		if to_day == 0 and _frame >= total:
			break
		if to_day > 0 and (float(game.state.hours) + 0.000001 >= end_hour or not game.state.alive or game.state.ended):
			break
	_finish_part()
	_remove_audio_capture()


func _audio_frame(rate: int, fps: int) -> PackedByteArray:
	var available := _capture.get_frames_available()
	if available > 0:
		_samples.append_array(_capture.get_buffer(available))
	var count := floori(float((_frame + 1) * rate) / fps) - floori(float(_frame * rate) / fps)
	var bytes := PackedByteArray()
	bytes.resize(count * 4)
	for i in range(count):
		if _sample_offset >= _samples.size():
			break
		var sample := _samples[_sample_offset]
		_sample_offset += 1
		bytes.encode_s16(i * 4, roundi(clampf(sample.x, -1, 1) * 32767))
		bytes.encode_s16(i * 4 + 2, roundi(clampf(sample.y, -1, 1) * 32767))
	if _sample_offset > rate:
		_samples = _samples.slice(_sample_offset)
		_sample_offset = 0
	return bytes


func _finish_part() -> void:
	if _writer:
		_writer.finish()
		_writer = null


func _remove_audio_capture() -> void:
	if _audio_slot >= 0:
		AudioServer.remove_bus_effect(0, _audio_slot)
		_audio_slot = -1
	_capture = null


func stop() -> void:
	_stopped = true


func _exit_tree() -> void:
	_finish_part()
	_remove_audio_capture()
