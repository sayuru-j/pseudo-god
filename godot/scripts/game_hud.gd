extends Control

const UiFactory = preload("res://scripts/game_ui.gd")
const ICONS := {
	"berry": "berry", "red-berry": "bad_berry", "stone": "stone", "sharp stone": "sharp_stone",
	"stick": "stick", "axe": "sharp_stone", "bundle": "stick", "log": "tree", "torch": "torch",
	"ash": "fire", "crushed berry": "berry", "cooked berry": "cooked_berry",
}

var game: Node
var ui: RefCounted
var dock_name := ""
var chronicle_dirty := true
var _mode := ""
var _clock: Label
var _detail: Label
var _subtitle: Label
var _headline: Label
var _meters: Dictionary = {}
var _meter_values: Dictionary = {}
var _sick: TextureRect
var _dock: PanelContainer
var _dock_content: VBoxContainer
var _inventory_key := ""
var _inventory_details: Label
var _bag_button: Button
var _pick: Button
var _drink: Button
var _sleep: Button
var _speed: OptionButton
var _pause: Button
var _toast: Label
var _toast_timer := 0.0
var _follow_toast := false
var _chat_messages: Array[String] = []
var _status_panel: PanelContainer
var _status_label: Label
var _sky_button: Button
var _mute: Button


func setup(host: Node) -> void:
	game = host
	ui = game.ui
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	hide()


func start(mode: String, title: String) -> void:
	_mode = mode
	for child in get_children():
		remove_child(child)
		child.queue_free()
	dock_name = ""
	_dock = null
	_inventory_key = ""
	_chat_messages.clear()
	chronicle_dirty = true
	_toast_timer = 0.0
	_meters.clear()
	_meter_values.clear()
	var clock_column: VBoxContainer = ui.column(3)
	_headline = ui.label(title if not title.is_empty() else ("Adventure" if mode == "adventure" else ""), 19, UiFactory.MUTED)
	_headline.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_headline.visible = not _headline.text.is_empty()
	clock_column.add_child(_headline)
	_clock = ui.label("Day 1 10:00", 32, UiFactory.GOLD, true)
	_clock.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	clock_column.add_child(_clock)
	var time_controls: HBoxContainer = ui.row(5)
	time_controls.alignment = BoxContainer.ALIGNMENT_CENTER
	_pause = ui.button("Pause", func(): game.time_paused = not game.time_paused)
	time_controls.add_child(_pause)
	if mode == "manual":
		time_controls.add_child(ui.button("Skip", func(): game.interact("skip"), "skip.png"))
		_speed = null
	else:
		_speed = ui.option(["1×", "2×", "10×", "50×", "200×"], 0, func(index: int): game.speed = game.SPEEDS[index])
		time_controls.add_child(_speed)
	clock_column.add_child(time_controls)
	ui.dock(self, ui.panel(clock_column, 10), PRESET_CENTER_TOP, 0, 18)
	var stats: VBoxContainer = ui.column(4)
	stats.custom_minimum_size.x = 188
	_meter(stats, "thirst", "Thirst", Color("72b8c1"))
	_meter(stats, "hunger", "Hunger", Color("bf8755"))
	_meter(stats, "energy", "Energy", Color("a1aa67"))
	if mode == "story":
		_meter(stats, "warmth", "Warmth", Color("da935e"))
		_meter(stats, "health", "Health", Color("b87770"))
	_sick = ui.image("sickness.png", Vector2(28, 28))
	_sick.tooltip_text = "Sickness"
	_sick.hide()
	stats.add_child(_sick)
	_detail = ui.label("", 15, UiFactory.MUTED)
	stats.add_child(_detail)
	ui.dock(self, ui.panel(stats, 12), PRESET_TOP_LEFT, 18, 19)

	var bottom: HBoxContainer = ui.row(6)
	_bag_button = ui.button("Pack", func(): toggle_dock("inventory"), "bag_pack.png")
	bottom.add_child(_bag_button)
	bottom.add_child(ui.button("Chronicle", func(): toggle_dock("chronicle")))
	if mode == "adventure":
		bottom.add_child(ui.button("Chat", func(): toggle_dock("chat"), "god_chat_icon.png"))
		bottom.add_child(ui.button("God Powers", func(): toggle_dock("powers")))
	ui.dock(self, bottom, PRESET_BOTTOM_LEFT, 18, 18)

	var corners: HBoxContainer = ui.row(6)
	_sky_button = ui.button("", func(): toggle_dock("weather"), "weather_auto.png")
	_sky_button.tooltip_text = "Weather"
	corners.add_child(_sky_button)
	_mute = ui.button("", func(): game.change_setting("mute", not game.settings.mute), "mute_on.png")
	_mute.tooltip_text = "Mute audio"
	corners.add_child(_mute)
	var options: Button = ui.button("", game.show_options, "settings.png")
	options.tooltip_text = "Options"
	corners.add_child(options)
	for button: Button in [_sky_button, _mute, options]:
		button.custom_minimum_size = Vector2(48, 48)
		button.add_theme_constant_override("icon_max_width", 44)
		for state in ["normal", "hover", "pressed", "disabled", "focus"]:
			button.add_theme_stylebox_override(state, StyleBoxEmpty.new())
	ui.dock(self, corners, PRESET_BOTTOM_RIGHT, 18, 18)

	var actions: HBoxContainer = ui.row()
	_pick = ui.button("Pick", func(): game.interact("pick"), "findings/berry.png")
	_drink = ui.button("Drink", func(): game.interact("drink"), "findings/drink.png")
	_sleep = ui.button("Sleep", func(): game.interact("sleep"))
	for child in [_pick, _drink, _sleep]:
		actions.add_child(child)
		child.hide()
	ui.dock(self, actions, PRESET_CENTER_BOTTOM, 0, 28)

	_toast = ui.label("", 28, UiFactory.PARCHMENT, true)
	_toast.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_toast.add_theme_color_override("font_outline_color", Color("21211a"))
	_toast.add_theme_constant_override("outline_size", 8)
	add_child(_toast)
	_toast.hide()
	_subtitle = ui.label("", 26, UiFactory.PARCHMENT, true)
	_subtitle.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	_subtitle.add_theme_color_override("font_outline_color", Color("21211a"))
	_subtitle.add_theme_constant_override("outline_size", 9)
	add_child(_subtitle)
	_subtitle.hide()
	var status_box: VBoxContainer = ui.column(11)
	_status_label = ui.label("", 31, UiFactory.GOLD, true)
	_status_label.horizontal_alignment = HORIZONTAL_ALIGNMENT_CENTER
	status_box.add_child(_status_label)
	status_box.add_child(ui.button("Restart", func(): game.start_session(game.launch, false, _mode == "story"), "", true))
	status_box.add_child(ui.button("Main Menu", game.show_title))
	_status_panel = ui.panel(status_box, 24)
	ui.dock(self, _status_panel, PRESET_CENTER, 0, 0)
	_status_panel.hide()


func _meter(parent: VBoxContainer, key: String, title: String, color: Color) -> void:
	var header: HBoxContainer = ui.row()
	var name_label: Label = ui.label(title, 16)
	name_label.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	header.add_child(name_label)
	var number: Label = ui.label("", 15, UiFactory.MUTED)
	header.add_child(number)
	parent.add_child(header)
	var bar := ProgressBar.new()
	bar.custom_minimum_size.y = 8
	bar.show_percentage = false
	bar.mouse_filter = Control.MOUSE_FILTER_IGNORE
	bar.add_theme_stylebox_override("fill", ui.box(color, Color.TRANSPARENT, 3, 0, 0))
	parent.add_child(bar)
	_meters[key] = bar
	_meter_values[key] = number


func update_state(state: Dictionary) -> void:
	if _clock == null:
		return
	_clock.text = state.clock
	for key in _meters:
		_meters[key].visible = state.has(key)
		var meter: ProgressBar = _meters[key]
		meter.get_parent().get_child(meter.get_index() - 1).visible = state.has(key)
		if state.has(key):
			_meters[key].value = float(state[key])
			_meter_values[key].text = "%d%%" % roundi(float(state[key]))
	_sick.visible = state.get("sick", false)
	_detail.visible = game.settings.details
	if _detail.visible:
		_detail.text = "%s\nTile %d, %d" % [state.detail, int(state.tileX), int(state.tileY)]
		if state.has("distance"):
			_detail.text += "  •  %.1f m" % (float(state.distance) * 2.0)
	_pause.text = "Unpause" if game.time_paused else "Pause"
	if is_instance_valid(_speed):
		var index: int = game.SPEEDS.find(game.speed)
		if index >= 0 and _speed.selected != index:
			_speed.select(index)
	_bag_button.text = "Pack (%d)" % state.inventory.size()
	var is_manual: bool = _mode == "manual" and state.alive
	var free := float(state.busy) <= 0.001
	_pick.visible = is_manual and state.get("pick") != null
	_pick.disabled = not free
	_drink.visible = is_manual and state.get("drink") != null
	_drink.disabled = not free
	_sleep.visible = is_manual
	_sleep.disabled = not free and state.action != "sleep"
	_sleep.text = "Wake (%d:%02d)" % [floori(float(state.busy) / 60.0), ceili(float(state.busy)) % 60] if state.action == "sleep" else "Sleep"
	var icon_path := "mute_off.png" if game.settings.mute else "mute_on.png"
	if _mute.icon == null or not _mute.icon.resource_path.ends_with(icon_path):
		_mute.icon = load("res://assets/ui/" + icon_path)
	var weather_path := "weather_%s.png" % String(game.settings.weather)
	if game.settings.weather == "cloudy": weather_path = "weather_clear.png"
	if _sky_button.icon == null or not _sky_button.icon.resource_path.ends_with(weather_path):
		_sky_button.icon = load("res://assets/ui/" + weather_path)
	_status_panel.visible = not state.alive or state.ended
	if _status_panel.visible:
		_status_label.text = "The First Miracle" if state.ended else "He died of %s." % str(state.get("deathCause", "exhaustion"))
	if dock_name == "inventory" and JSON.stringify(state.inventory) != _inventory_key:
		_build_inventory()
	if dock_name == "chronicle" and chronicle_dirty:
		_build_chronicle()
	if _toast.visible or _subtitle.visible:
		var label: Label = _subtitle if _follow_toast else _toast
		var point := Vector2(size.x * 0.5, size.y * 0.80)
		if _follow_toast:
			var camera: Camera3D = game.island.camera
			var head: Vector3 = game.island.avatar.position + Vector3.UP * 2.08
			if not camera.is_position_behind(head):
				point = camera.unproject_position(head)
		label.position = Vector2(clampf(point.x - label.size.x * 0.5, 10, maxf(10, size.x - label.size.x - 10)), maxf(12, point.y - label.size.y))


func _process(dt: float) -> void:
	if _toast_timer <= 0.0 or not is_instance_valid(_toast) or not visible:
		return
	_toast_timer -= dt
	if _toast_timer <= 0.0:
		_toast.hide()
		_subtitle.hide()


func show_toast(text: String, duration: float, follow_avatar := false) -> void:
	if _toast == null or text.is_empty():
		return
	_toast.hide()
	_subtitle.hide()
	_follow_toast = follow_avatar
	_toast_timer = duration
	var label := _subtitle if follow_avatar else _toast
	label.text = text
	label.reset_size()
	label.show()


func toggle_dock(name: String) -> void:
	show_dock("" if dock_name == name else name)


func show_dock(name: String) -> void:
	if is_instance_valid(_dock):
		remove_child(_dock)
		_dock.queue_free()
	_dock = null
	dock_name = name
	if name.is_empty():
		return
	_dock_content = ui.column(7)
	_dock_content.custom_minimum_size.x = 295
	_dock = ui.panel(_dock_content, 14)
	if name == "weather":
		ui.dock(self, _dock, PRESET_BOTTOM_RIGHT, 18, 66)
	else:
		ui.dock(self, _dock, PRESET_BOTTOM_LEFT, 18, 66)
	match name:
		"inventory": _build_inventory()
		"chronicle": _build_chronicle()
		"chat": _build_chat()
		"powers": _build_powers()
		"weather": _build_weather()


func _dock_title(text: String) -> void:
	for child in _dock_content.get_children():
		_dock_content.remove_child(child)
		child.queue_free()
	var row: HBoxContainer = ui.row()
	var title: Label = ui.label(text, 27, UiFactory.GOLD, true)
	title.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	row.add_child(title)
	var close: Button = ui.button("×", func(): show_dock(""))
	close.tooltip_text = "Close"
	row.add_child(close)
	_dock_content.add_child(row)


func _build_inventory() -> void:
	_dock_title("Inventory")
	var items: Array = game.state.inventory
	_inventory_key = JSON.stringify(items)
	_inventory_details = ui.label("Choose an item.", 18, UiFactory.MUTED)
	var slots := GridContainer.new()
	slots.columns = 5 if _mode == "manual" else 6
	slots.add_theme_constant_override("h_separation", 5)
	for index in range(slots.columns):
		var id := ""
		var count := 1
		if index < items.size():
			if items[index] is Dictionary:
				id = items[index].id
				count = int(items[index].count)
			else:
				id = str(items[index])
		var icon_path := "findings/%s.png" % ICONS.get(id, "placeholder")
		var slot: Button = ui.button(str(count) if count > 1 else "", Callable(), icon_path if not id.is_empty() else "")
		slot.custom_minimum_size = Vector2(42, 45)
		slot.disabled = id.is_empty()
		var title := id.replace("-", " ").capitalize()
		slot.tooltip_text = title
		slot.pressed.connect(func(): _choose_item(index, title, count))
		slots.add_child(slot)
	_dock_content.add_child(slots)
	_dock_content.add_child(_inventory_details)


func _choose_item(index: int, title: String, count: int) -> void:
	_inventory_details.text = "%s  ×%d" % [title, count]
	if _mode != "manual":
		return
	var old := _dock_content.get_node_or_null("ItemActions")
	if old:
		_dock_content.remove_child(old)
		old.queue_free()
	var actions: HBoxContainer = ui.row()
	actions.name = "ItemActions"
	actions.add_child(ui.button("Eat", func(): game.interact("eat", index)))
	actions.add_child(ui.button("Drop", func(): game.interact("drop", index)))
	_dock_content.add_child(actions)


func _build_chronicle() -> void:
	chronicle_dirty = false
	_dock_title("Chronicle")
	var scroll := ScrollContainer.new()
	scroll.custom_minimum_size = Vector2(335, 275)
	scroll.horizontal_scroll_mode = ScrollContainer.SCROLL_MODE_DISABLED
	var entries: VBoxContainer = ui.column(6)
	entries.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	for gift in game.genesis.get("gifts", []):
		var gift_row: HBoxContainer = ui.row()
		var icon := str(gift.get("icon", ""))
		if icon.begins_with("ui/") and ResourceLoader.exists("res://assets/" + icon):
			gift_row.add_child(ui.image(icon.trim_prefix("ui/"), Vector2(26, 26)))
		gift_row.add_child(ui.label(str(gift.label), 18, UiFactory.GOLD, true))
		gift_row.tooltip_text = str(gift.desc)
		entries.add_child(gift_row)
	if game.chronicle.is_empty():
		entries.add_child(ui.label("The chronicle is empty.", 19, UiFactory.MUTED))
	for event in game.chronicle.slice(0, 65):
		var entry: Label = ui.label("%s · %s" % [event.clock, event.text], 17)
		entry.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
		entries.add_child(entry)
	scroll.add_child(entries)
	_dock_content.add_child(scroll)


func _build_chat() -> void:
	_dock_title("God Chat")
	var log_view := RichTextLabel.new()
	log_view.custom_minimum_size = Vector2(340, 170)
	log_view.scroll_following = true
	log_view.text = "\n".join(_chat_messages)
	_dock_content.add_child(log_view)
	var input := LineEdit.new()
	input.placeholder_text = "Speak to him…"
	input.max_length = 240
	input.size_flags_horizontal = Control.SIZE_EXPAND_FILL
	var row: HBoxContainer = ui.row()
	row.add_child(input)
	var send := func(value: String):
		var text := value.strip_edges()
		if text.is_empty(): return
		var response: Dictionary = game.call_sim("chat", {"text": text})
		if not response.has("reply"): return
		_chat_messages.append("God · %s" % text)
		_chat_messages.append("Man · %s" % response.reply)
		log_view.text = "\n".join(_chat_messages)
		input.clear()
		show_toast(str(response.reply), 3.5, true)
	input.text_submitted.connect(send)
	row.add_child(ui.button("Send", func(): send.call(input.text)))
	_dock_content.add_child(row)
	for prompt in ["Who are you?", "Are you thirsty?", "What are you doing?"]:
		_dock_content.add_child(ui.button(prompt, func(): send.call(prompt)))


func _build_powers() -> void:
	_dock_title("God Powers")
	_dock_content.add_child(ui.button("Make a spring", func():
		game.god_tool = "ping"
		game.notice("Select a walkable tile.")
		show_dock("")))
	_dock_content.add_child(ui.button("Strike a tree", func():
		game.god_tool = "strike"
		game.notice("Select a tree.")
		show_dock("")))
	_dock_content.add_child(ui.button("Empty inventory", func():
		var response: Dictionary = game.call_sim("empty")
		game.notice("Inventory empty queued." if response.get("ok", false) else "The pack is empty or a request is already queued.")))


func _build_weather() -> void:
	_dock_title("Weather")
	var hours := [-1.0, 6.5, 11.0, 18.0, 23.0]
	var current: int = hours.find(game.island.light_hour)
	var labels := ["Live lighting", "Dawn", "Daylight", "Sunset", "Moonlight"]
	if current == -1:
		current = hours.size()
		hours.append(game.island.light_hour)
		labels.append("Custom lighting")
	var lighting: OptionButton = ui.option(labels, current, func(index: int):
		game.island.light_hour = hours[index])
	lighting.tooltip_text = "Preview lighting without changing the survival clock."
	_dock_content.add_child(lighting)
	_dock_content.add_child(HSeparator.new())
	for weather in game.WEATHER:
		var button: Button = ui.button(str(weather).capitalize(), func():
			game.change_setting("weather", weather)
			_build_weather(), "", weather == game.settings.weather)
		_dock_content.add_child(button)
