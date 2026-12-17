extends Control

const UiFactory = preload("res://scripts/game_ui.gd")
const TILE_NAMES := ["Sea", "Sand", "Grass", "Freshwater", "Stone", "Tree", "Stump", "Berry", "Poison Berry", "Burning Tree", "Burnt Stump", "Campfire"]
const TILE_IDS := ["sea", "sand", "grass", "freshwater", "stone", "tree", "stump", "berry", "poisonBerry", "burningTree", "burntStump", "campfire"]
const TOOLS := ["brush", "fill", "eraser", "start"]

var game: Node
var ui: RefCounted
var painting := false
var testing := false
var map: Dictionary = {}
var timeline: Array = []
var _changed := false
var _paint_begin := false
var _previous_tile := Vector2i(-1, -1)
var _tool := 0
var _tile := 2
var _brush := 1
var _timeline_target := Vector2i(-1, -1)
var _status: Label
var _start_at: LineEdit
var _timeline_text: TextEdit
var _undo: Button
var _redo: Button


func setup(host: Node) -> void:
	game = host
	ui = game.ui
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	hide()


func open_blank(extent: int) -> void:
	_open(game.call_sim("editor.open", {"size": extent}))


func open_pack(id: String) -> void:
	var folder := "res://assets/stories/%s/" % id
	_open(game.call_sim("editor.open", {"map": game.read_json(folder + "map.json"), "timeline": game.read_json(folder + "timeline.json")}))


func import_map() -> void:
	game.select_file("Import story map", FileDialog.FILE_MODE_OPEN_FILE, "*.json ; Story map", func(path: String):
		var raw: Variant = game.read_json(path)
		if not raw is Dictionary:
			game.notice("Map JSON could not be read.")
			return
		var adjacent: Variant = game.read_json(path.get_base_dir().path_join("timeline.json"))
		var events: Array = adjacent if adjacent is Array else []
		_open(game.call_sim("editor.open", {"map": raw, "timeline": events})))


func _open(response: Dictionary, reset := true) -> void:
	if not response.has("map"):
		return
	testing = false
	game.ready_to_play = false
	game.close_modal()
	game.mode = "editor"
	game.hud.hide()
	game.audio.scene_mode("editor")
	game.island.show_avatar = false
	game.island.follow = false
	game.island.orbit = false
	game.state = response.state
	if reset:
		game.island.zoom = clampf(float(response.map.size) * 0.64, 14, 78)
		game.island.pitch = deg_to_rad(66.0)
	game.island.set_grid(response.grid, reset)
	map = response.map
	timeline = response.timeline
	game.island.mark_tile(Vector2i(int(map.start[0]), int(map.start[1])), true)
	if reset or not is_instance_valid(_status):
		_build()
	else:
		_start_at.text = str(map.startAt)
		_timeline_text.text = JSON.stringify(timeline, "  ", false)
	_update_status(response)
	show()


func _build() -> void:
	for child in get_children():
		remove_child(child)
		child.queue_free()
	var tools: VBoxContainer = ui.column(7)
	tools.custom_minimum_size.x = 250
	tools.add_child(ui.label("Map Editor", 31, UiFactory.GOLD, true))
	_status = ui.label("", 16, UiFactory.MUTED)
	_status.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
	tools.add_child(_status)
	tools.add_child(ui.option(["Brush", "Flood Fill", "Eraser", "Set Start"], _tool, func(index: int): _tool = index))
	tools.add_child(ui.option(TILE_NAMES, _tile, func(index: int): _tile = index))
	tools.add_child(ui.option(["1 × 1", "3 × 3", "5 × 5"], (_brush - 1) / 2, func(index: int): _brush = index * 2 + 1))
	var history: HBoxContainer = ui.row()
	_undo = ui.button("Undo", func(): _refresh(game.call_sim("editor.undo")))
	_redo = ui.button("Redo", func(): _refresh(game.call_sim("editor.redo")))
	history.add_child(_undo)
	history.add_child(_redo)
	tools.add_child(history)
	tools.add_child(ui.button("Import Map…", import_map))
	tools.add_child(ui.button("Export Map…", export_map))
	tools.add_child(ui.button("Playtest", _playtest, "", true))
	tools.add_child(ui.button("Main Menu", game.show_title))
	ui.dock(self, ui.panel(tools), PRESET_TOP_LEFT, 15, 15)
	var sequence: VBoxContainer = ui.column(7)
	sequence.custom_minimum_size.x = 328
	sequence.add_child(ui.label("Timeline", 28, UiFactory.GOLD, true))
	_start_at = LineEdit.new()
	_start_at.placeholder_text = "Day 1 10:00"
	_start_at.tooltip_text = "Opening time on the story clock"
	_start_at.text = str(map.startAt)
	sequence.add_child(_start_at)
	_timeline_text = TextEdit.new()
	_timeline_text.custom_minimum_size = Vector2(328, 218)
	_timeline_text.text = JSON.stringify(timeline, "  ", false)
	_timeline_text.placeholder_text = "Story timeline JSON"
	sequence.add_child(_timeline_text)
	var event_row: HBoxContainer = ui.row()
	var event_type: OptionButton = ui.option(["Ping", "Empty", "Strike", "Say"], 0, Callable())
	var tick: SpinBox = ui.spin(0, 999999, 0)
	tick.tooltip_text = "Minutes since story start"
	event_row.add_child(event_type)
	event_row.add_child(tick)
	event_row.add_child(ui.button("Add Event", func(): _add_event(event_type.selected, int(tick.value))))
	sequence.add_child(event_row)
	var files: HBoxContainer = ui.row()
	files.add_child(ui.button("Import…", _import_timeline))
	files.add_child(ui.button("Export…", _export_timeline))
	files.add_child(ui.button("Validate", func(): _validate()))
	sequence.add_child(files)
	ui.dock(self, ui.panel(sequence), PRESET_TOP_RIGHT, 15, 15)
	var footer: Label = ui.label("Drag to paint  •  Middle drag or Space + drag to pan  •  Wheel to zoom  •  Ctrl+Z to undo", 17)
	ui.dock(self, ui.panel(footer, 9), PRESET_CENTER_BOTTOM, 0, 14)


func _refresh(response: Dictionary) -> void:
	if not response.has("map"):
		return
	var opening := _start_at.text
	map = response.map
	map.startAt = opening
	game.state = response.state
	game.island.set_grid(response.grid)
	game.island.mark_tile(Vector2i(int(map.start[0]), int(map.start[1])), true)
	_update_status(response)


func _update_status(response: Dictionary) -> void:
	_status.text = "%d × %d   •   Start (%d, %d)" % [map.size, map.size, map.start[0], map.start[1]]
	_undo.disabled = not response.get("undo", false)
	_redo.disabled = not response.get("redo", false)


func begin_stroke(tile: Vector2i) -> void:
	painting = true
	_changed = false
	_paint_begin = true
	_previous_tile = Vector2i(-1, -1)
	_timeline_target = tile
	paint_at(tile)
	if _tool in [1, 3]:
		end_stroke()


func paint_at(tile: Vector2i) -> void:
	if tile.x < 0 or tile.y < 0 or tile == _previous_tile:
		return
	var hops := 1 if _previous_tile.x < 0 else maxi(abs(tile.x - _previous_tile.x), abs(tile.y - _previous_tile.y))
	var origin := tile if _previous_tile.x < 0 else _previous_tile
	for step in range(1, hops + 1):
		var target := Vector2i(Vector2(origin).lerp(Vector2(tile), float(step) / hops).round())
		var result: Dictionary = game.call_sim("editor.paint", {"x": target.x, "y": target.y, "tool": TOOLS[_tool], "tile": TILE_IDS[_tile], "brush": _brush, "begin": _paint_begin})
		_paint_begin = false
		_changed = _changed or result.get("changed", false)
	_previous_tile = tile
	game.island.mark_tile(tile)


func end_stroke() -> void:
	if not painting:
		return
	painting = false
	if _changed:
		_refresh(game.call_sim("editor.snapshot"))
	elif not _paint_begin:
		game.call_sim("editor.discard")


func _process(_dt: float) -> void:
	if painting and not Input.is_mouse_button_pressed(MOUSE_BUTTON_LEFT):
		end_stroke()


func editor_key(event: InputEventKey) -> bool:
	if event.ctrl_pressed and event.physical_keycode in [KEY_Y, KEY_Z]:
		var redo := event.shift_pressed or event.physical_keycode == KEY_Y
		_refresh(game.call_sim("editor.redo" if redo else "editor.undo"))
		return true
	if event.physical_keycode == KEY_F:
		game.island.focus = game.island.tile_position(float(map.start[0]), float(map.start[1]))
		return true
	return false


func _read_timeline() -> Variant:
	var parsed: Variant = JSON.parse_string(_timeline_text.text)
	if not parsed is Array:
		game.notice("The timeline must be a valid JSON array.")
		return null
	return parsed


func _add_event(kind: int, tick: int) -> void:
	var parsed: Variant = _read_timeline()
	if parsed == null:
		return
	var event := {"tick": tick, "type": ["ping", "empty", "strike", "say"][kind]}
	if kind in [0, 2]:
		if _timeline_target.x >= 0:
			event.tile = [_timeline_target.x, _timeline_target.y]
		else:
			event.tile = "nearMan"
			event.distance = 1
	elif kind == 3:
		event.text = "…"
	parsed.append(event)
	_timeline_text.text = JSON.stringify(parsed, "  ", false)


func _validate(announce := true) -> Dictionary:
	var events: Variant = _read_timeline()
	if events == null:
		return {}
	var checked: Dictionary = game.call_sim("editor.validate", {"startAt": _start_at.text.strip_edges(), "timeline": events})
	if not checked.has("map"):
		return {}
	map = checked.map
	timeline = checked.timeline
	if announce:
		game.notice("Map and timeline are valid.")
	return checked


func _import_timeline() -> void:
	game.select_file("Import story timeline", FileDialog.FILE_MODE_OPEN_FILE, "*.json ; Story timeline", func(path: String):
		var events: Variant = game.read_json(path)
		if events is Array:
			_timeline_text.text = JSON.stringify(events, "  ", false)
		else:
			game.notice("The timeline must be a JSON array."))


func export_map() -> void:
	var validated: Dictionary = game.call_sim("editor.validate", {"startAt": _start_at.text.strip_edges(), "timeline": []})
	if validated.has("map"):
		game.select_file("Export story map", FileDialog.FILE_MODE_SAVE_FILE, "*.json ; Story map", func(path: String): game.write_json(path, validated.map), "map.json")


func _export_timeline() -> void:
	var validated := _validate(false)
	if validated.has("timeline"):
		game.select_file("Export story timeline", FileDialog.FILE_MODE_SAVE_FILE, "*.json ; Story timeline", func(path: String): game.write_json(path, validated.timeline), "timeline.json")


func _playtest() -> void:
	var validated := _validate(false)
	if not validated.has("map"):
		return
	testing = game.start_session({"mode": "story", "id": "__editor_test__", "title": "Story Playtest", "map": map, "timeline": timeline})


func return_to_editor() -> void:
	game._cancel_dialogue()
	_open(game.call_sim("editor.snapshot"), false)
