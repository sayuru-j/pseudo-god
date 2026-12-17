extends RefCounted

const BOOK = preload("res://assets/ui/Celtica-Book.ttf")
const BOLD = preload("res://assets/ui/Celtica-Bold.ttf")
const GOLD = Color("e3c88a")
const PARCHMENT = Color("f7e7c3")
const MUTED = Color("c6b896")

var theme: Theme


func _init() -> void:
	theme = Theme.new()
	theme.default_font = BOOK
	theme.default_font_size = 20
	for kind in ["Label", "Button", "CheckButton", "CheckBox", "OptionButton", "LineEdit", "TextEdit", "RichTextLabel"]:
		theme.set_color("font_color", kind, PARCHMENT)
		theme.set_color("font_hover_color", kind, Color("fff4d3"))
		theme.set_color("font_pressed_color", kind, Color("ffe0a5"))
		theme.set_color("font_disabled_color", kind, Color("837968"))
	for kind in ["Button", "OptionButton", "CheckButton", "CheckBox"]:
		theme.set_stylebox("normal", kind, box(Color("252823"), Color("62573e"), 5, 10, 5))
		theme.set_stylebox("hover", kind, box(Color("36392d"), GOLD, 5, 10, 5))
		theme.set_stylebox("pressed", kind, box(Color("4a4331"), GOLD, 5, 10, 5))
		theme.set_stylebox("disabled", kind, box(Color("252720"), Color("454338"), 5, 10, 5))
		theme.set_stylebox("focus", kind, box(Color.TRANSPARENT, Color("c2af7e"), 5, 10, 5))
	theme.set_stylebox("normal", "LineEdit", box(Color("111711"), Color("6d5d40"), 5, 11, 6))
	theme.set_stylebox("normal", "TextEdit", box(Color("111711"), Color("6d5d40"), 5, 11, 6))
	theme.set_stylebox("panel", "PopupMenu", box(Color("20251e"), Color("807251"), 5, 10, 6))
	theme.set_stylebox("hover", "PopupMenu", box(Color("494332"), Color.TRANSPARENT, 3, 9, 4))
	theme.set_stylebox("panel", "PanelContainer", box(Color(0.085, 0.107, 0.089, 0.95), Color("746345"), 9, 20, 15))
	theme.set_stylebox("background", "ProgressBar", box(Color("171c16"), Color("645b45"), 4, 0, 0))
	theme.set_stylebox("fill", "ProgressBar", box(Color("a4a66a"), Color.TRANSPARENT, 3, 0, 0))


func box(fill: Color, border: Color, radius: int, horizontal: int, vertical: int) -> StyleBoxFlat:
	var style := StyleBoxFlat.new()
	style.bg_color = fill
	style.border_color = border
	style.set_border_width_all(0 if border.a == 0.0 else 1)
	style.set_corner_radius_all(radius)
	style.content_margin_left = horizontal
	style.content_margin_right = horizontal
	style.content_margin_top = vertical
	style.content_margin_bottom = vertical
	return style


func label(text: String, size := 20, color := PARCHMENT, bold := false) -> Label:
	var item := Label.new()
	item.text = text
	item.add_theme_font_size_override("font_size", size)
	item.add_theme_color_override("font_color", color)
	if bold:
		item.add_theme_font_override("font", BOLD)
	item.mouse_filter = Control.MOUSE_FILTER_IGNORE
	return item


func button(text: String, callback: Callable, icon_path := "", primary := false) -> Button:
	var item := Button.new()
	item.text = text
	item.custom_minimum_size.y = 33
	if callback.is_valid():
		item.pressed.connect(callback)
	if not icon_path.is_empty() and ResourceLoader.exists("res://assets/ui/" + icon_path):
		item.icon = load("res://assets/ui/" + icon_path)
		item.expand_icon = true
		item.add_theme_constant_override("icon_max_width", 24)
		if text.is_empty():
			item.custom_minimum_size.x = 39
	if primary:
		item.add_theme_stylebox_override("normal", box(Color("504230"), Color("ab8c54"), 5, 12, 5))
	return item


func column(separation := 9) -> VBoxContainer:
	var item := VBoxContainer.new()
	item.add_theme_constant_override("separation", separation)
	return item


func row(separation := 8) -> HBoxContainer:
	var item := HBoxContainer.new()
	item.add_theme_constant_override("separation", separation)
	return item


func panel(content: Control, padding := 16) -> PanelContainer:
	var item := PanelContainer.new()
	item.add_theme_stylebox_override("panel", box(Color(0.082, 0.106, 0.087, 0.93), Color("746345"), 8, padding, padding))
	item.add_child(content)
	return item


func image(path: String, size: Vector2) -> TextureRect:
	var item := TextureRect.new()
	item.texture = load("res://assets/ui/" + path)
	item.custom_minimum_size = size
	item.expand_mode = TextureRect.EXPAND_IGNORE_SIZE
	item.stretch_mode = TextureRect.STRETCH_KEEP_ASPECT_CENTERED
	item.mouse_filter = Control.MOUSE_FILTER_IGNORE
	return item


func option(values: Array, selected: int, callback: Callable) -> OptionButton:
	var control := OptionButton.new()
	for value in values:
		control.add_item(str(value))
	control.select(clampi(selected, 0, values.size() - 1))
	if callback.is_valid():
		control.item_selected.connect(callback)
	return control


func spin(minimum: int, maximum: int, value: int) -> SpinBox:
	var control := SpinBox.new()
	control.min_value = minimum
	control.max_value = maximum
	control.value = value
	control.custom_minimum_size.x = 90
	return control


func fill(parent: Control, child: Control, preset := Control.PRESET_FULL_RECT) -> void:
	parent.add_child(child)
	child.set_anchors_and_offsets_preset(preset)


func dock(parent: Control, child: Control, preset: int, horizontal: float, vertical: float) -> void:
	parent.add_child(child)
	child.set_anchors_and_offsets_preset(preset)
	var from_right := preset in [Control.PRESET_TOP_RIGHT, Control.PRESET_BOTTOM_RIGHT, Control.PRESET_CENTER_RIGHT]
	var from_bottom := preset in [Control.PRESET_BOTTOM_LEFT, Control.PRESET_BOTTOM_RIGHT, Control.PRESET_CENTER_BOTTOM]
	var centered_x := preset in [Control.PRESET_CENTER_TOP, Control.PRESET_CENTER_BOTTOM, Control.PRESET_CENTER]
	var centered_y := preset in [Control.PRESET_CENTER_LEFT, Control.PRESET_CENTER_RIGHT, Control.PRESET_CENTER]
	child.grow_horizontal = Control.GROW_DIRECTION_BOTH if centered_x else (Control.GROW_DIRECTION_BEGIN if from_right else Control.GROW_DIRECTION_END)
	child.grow_vertical = Control.GROW_DIRECTION_BOTH if centered_y else (Control.GROW_DIRECTION_BEGIN if from_bottom else Control.GROW_DIRECTION_END)
	var margin := Vector2(-horizontal if from_right else horizontal, -vertical if from_bottom else vertical)
	child.offset_left += margin.x
	child.offset_right += margin.x
	child.offset_top += margin.y
	child.offset_bottom += margin.y
