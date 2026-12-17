extends Node3D

const TERRAIN_SHADER = preload("res://assets/terrain.gdshader")
const WATER_SHADER = preload("res://assets/water.gdshader")
const GRASS_SHADER = preload("res://assets/grass.gdshader")
const LEAVES_SHADER = preload("res://assets/leaves.gdshader")
const MAN_MODEL = preload("res://assets/models/man.glb")
const WATER_Y := 0.02
const TERRAIN_COLORS := [Color("395052"), Color("b5a276"), Color("687b3f"), Color("537166"), Color("777260")]
const MODELS := {
	"berry": ["blue_berry_bush_full", 0.90], "empty_berry": ["blue_berry_bush_empty", 0.83],
	"poison": ["red_berry_bush_full", 0.90], "empty_poison": ["red_berry_bush_empty", 0.83],
	"stump": ["tree_stump", 0.48], "ash": ["burnt_stump_with_ash", 0.50],
	"burnt": ["burnt_tree", 2.25], "rock0": ["rock_small", 0.39],
	"rock1": ["rock_medium", 0.55], "rock2": ["rock_large", 0.69], "rock3": ["rock_flat", 0.31],
}

var camera: Camera3D
var focus := Vector3.ZERO
var zoom := 13.0
var heading := deg_to_rad(39.0)
var pitch := deg_to_rad(38.0)
var follow := true
var orbit := false
var world_size := 0
var tiles: Array = []
var imported_grid: Dictionary = {}
var grass_quality := 2
var show_sight := false
var show_collision := false
var show_avatar := true
var animation_override := ""
var animation_loop := false
var avatar: Node3D
var player: AnimationPlayer
var season := "auto"
var atmosphere: Environment
var sky_material: ProceduralSkyMaterial
var sun: DirectionalLight3D
var weather_rain: GPUParticles3D
var water_material: ShaderMaterial
var grass_material: ShaderMaterial
var torch: OmniLight3D

var _terrain: MeshInstance3D
var _props: Node3D
var _overlay: MeshInstance3D
var _marker: MeshInstance3D
var _selection: MeshInstance3D
var _grass: MultiMeshInstance3D
var _surfaces: Dictionary = {}
var _leaf_materials: Array[ShaderMaterial] = []
var _wind := 0.5
var _elevations := PackedFloat32Array()
var _mesh_heights := PackedFloat32Array()
var _mesh_edge := 0
var _target := Vector3.ZERO
var _current_animation := ""
var _pending_flash := 0.0
var _sun_energy := 0.0
var _visual_time := 0.0
var _overlay_stamp := ""
var _clear_color := Color("9ea99b")
var _light_color := Color("fff0c7")
var _last_weather_hour := -1.0
var _last_rain := false
var _last_preview := ""


func _ready() -> void:
	camera = Camera3D.new()
	camera.fov = 37.0
	camera.near = 0.12
	camera.far = 420.0
	add_child(camera)
	camera.current = true
	atmosphere = Environment.new()
	atmosphere.background_mode = Environment.BG_SKY
	atmosphere.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	atmosphere.tonemap_mode = Environment.TONE_MAPPER_LINEAR
	atmosphere.fog_light_energy = 0.75
	atmosphere.fog_density = 0.009
	atmosphere.fog_sky_affect = 0.1
	sky_material = ProceduralSkyMaterial.new()
	sky_material.sun_angle_max = 4.0
	sky_material.sky_curve = 0.33
	var sky := Sky.new()
	sky.sky_material = sky_material
	atmosphere.sky = sky
	var world_environment := WorldEnvironment.new()
	world_environment.environment = atmosphere
	add_child(world_environment)
	sun = DirectionalLight3D.new()
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 62.0
	sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
	add_child(sun)
	_terrain = MeshInstance3D.new()
	_terrain.name = "Terrain"
	var terrain_material := ShaderMaterial.new()
	terrain_material.shader = TERRAIN_SHADER
	_terrain.material_override = terrain_material
	add_child(_terrain)
	water_material = ShaderMaterial.new()
	water_material.shader = WATER_SHADER
	var ocean := MeshInstance3D.new()
	var sea_plane := PlaneMesh.new()
	sea_plane.size = Vector2(700, 700)
	ocean.mesh = sea_plane
	ocean.position.y = WATER_Y
	ocean.material_override = water_material
	ocean.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(ocean)
	_props = Node3D.new()
	add_child(_props)
	grass_material = ShaderMaterial.new()
	grass_material.shader = GRASS_SHADER
	_grass = MultiMeshInstance3D.new()
	_grass.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_grass.material_override = grass_material
	add_child(_grass)
	_overlay = MeshInstance3D.new()
	_overlay.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_overlay.material_override = _overlay_material(Color.WHITE)
	add_child(_overlay)
	_marker = _make_marker(Color("ffe38b"), 0.43)
	_selection = _make_marker(Color("6ce5df"), 0.26)
	weather_rain = _make_rain()
	avatar = MAN_MODEL.instantiate()
	add_child(avatar)
	avatar.name = "Man"
	avatar.scale = Vector3.ONE * 1.14
	player = avatar.find_child("AnimationPlayer", true, false) as AnimationPlayer
	_prepare_animations()
	torch = OmniLight3D.new()
	torch.position.y = 1.15
	torch.light_color = Color("ffb45c")
	torch.light_energy = 1.25
	torch.omni_range = 4.0
	torch.hide()
	avatar.add_child(torch)
	_set_weather(10.0, false)
	_update_camera(0.0, true)


func set_grid(grid: Dictionary, reset_camera := false) -> void:
	if grid.is_empty():
		return
	var old_tiles := tiles
	tiles = grid.tiles
	if grid.has("size"):
		imported_grid = grid
		world_size = int(grid.size)
		_rebuild_terrain()
		_rebuild_grass()
		if reset_camera:
			focus = tile_position(float(grid.spawn.x), float(grid.spawn.y))
			_target = focus
			avatar.position = focus
			_update_camera(0.0, true)
	elif _water_changed(old_tiles):
		_rebuild_terrain()
	if grid.has("size") or old_tiles != tiles:
		_rebuild_props()
	_overlay_stamp = ""


func _water_changed(previous: Array) -> bool:
	for y in range(world_size):
		var row: String = tiles[y]
		var old_row: String = previous[y]
		if row == old_row:
			continue
		for x in range(world_size):
			var before := old_row.unicode_at(x) - 65
			var after := row.unicode_at(x) - 65
			if _is_water(before) != _is_water(after):
				return true
	return false


func tile_code(x: int, y: int) -> int:
	if x < 0 or y < 0 or x >= world_size or y >= world_size:
		return 0
	return tiles[y].unicode_at(x) - 65


func _is_water(code: int) -> bool:
	return code == 0 or code == 3


func _sample(values: PackedFloat32Array, edge: int, x: float, y: float) -> float:
	var sx := clampf(x, 0.0, edge - 1.0)
	var sy := clampf(y, 0.0, edge - 1.0)
	var left := mini(floori(sx), edge - 2)
	var top := mini(floori(sy), edge - 2)
	var index := top * edge + left
	return lerpf(lerpf(values[index], values[index + 1], sx - left),
		lerpf(values[index + edge], values[index + edge + 1], sx - left), sy - top)


func surface_y(world_x: float, world_z: float) -> float:
	if _mesh_edge < 2:
		return 0.0
	return maxf(WATER_Y, _sample(_mesh_heights, _mesh_edge, world_x * 2.0, world_z * 2.0))


func tile_position(x: float, y: float) -> Vector3:
	return Vector3(x + 0.5, surface_y(x + 0.5, y + 0.5), y + 0.5)


func _ground_color(x: int, y: int) -> Color:
	var code := tile_code(x, y)
	var ground: Color = TERRAIN_COLORS[code] if code <= 4 else TERRAIN_COLORS[2]
	var variation := 0.10 * (_noise(x, y, 9) - 0.45)
	return ground.lightened(variation) if variation >= 0 else ground.darkened(-variation)


func _rebuild_terrain() -> void:
	var levels: Array = imported_grid.heights
	var lower := 0.05 if imported_grid.custom else float(imported_grid.hMin)
	var upper := 0.75 if imported_grid.custom else float(imported_grid.hMax)
	_elevations.resize(world_size * world_size)
	for y in range(world_size):
		for x in range(world_size):
			var kind := tile_code(x, y)
			var height := 0.23 + 2.12 * clampf((float(levels[y][x]) - lower) / maxf(0.0001, upper - lower), 0, 1)
			if kind == 1:
				height = 0.12 + height * 0.18
			elif _is_water(kind):
				var near_land := false
				for offset in [Vector2i.LEFT, Vector2i.RIGHT, Vector2i.UP, Vector2i.DOWN]:
					if not _is_water(tile_code(x + offset.x, y + offset.y)):
						near_land = true
						break
				height = -0.12 if near_land else (-1.40 if kind == 0 else -0.70)
			_elevations[y * world_size + x] = height
	_mesh_edge = world_size * 2 + 1
	_mesh_heights.resize(_mesh_edge * _mesh_edge)
	var vertices := PackedVector3Array()
	var normals := PackedVector3Array()
	var colors := PackedColorArray()
	var indices := PackedInt32Array()
	vertices.resize(_mesh_heights.size())
	normals.resize(vertices.size())
	colors.resize(vertices.size())
	var depth := Image.create_empty(_mesh_edge, _mesh_edge, false, Image.FORMAT_RF)
	for gy in range(_mesh_edge):
		for gx in range(_mesh_edge):
			var x := gx * 0.5 - 0.5
			var y := gy * 0.5 - 0.5
			var height := _sample(_elevations, world_size, x, y)
			var index := gy * _mesh_edge + gx
			_mesh_heights[index] = height
			vertices[index] = Vector3(gx * 0.5, height, gy * 0.5)
			var left := clampi(floori(x), 0, world_size - 1)
			var top := clampi(floori(y), 0, world_size - 1)
			var right := mini(left + 1, world_size - 1)
			var bottom := mini(top + 1, world_size - 1)
			var fx := clampf(x - left, 0, 1)
			var fy := clampf(y - top, 0, 1)
			colors[index] = _ground_color(left, top).lerp(_ground_color(right, top), fx).lerp(
				_ground_color(left, bottom).lerp(_ground_color(right, bottom), fx), fy)
			depth.set_pixel(gx, gy, Color(clampf((WATER_Y - height) / 1.3, 0, 1), 0, 0))
			if gx < _mesh_edge - 1 and gy < _mesh_edge - 1:
				indices.append_array([index, index + 1, index + _mesh_edge, index + 1, index + _mesh_edge + 1, index + _mesh_edge])
	for gy in range(_mesh_edge):
		for gx in range(_mesh_edge):
			var index := gy * _mesh_edge + gx
			var dx := _mesh_heights[gy * _mesh_edge + mini(gx + 1, _mesh_edge - 1)] - _mesh_heights[gy * _mesh_edge + maxi(gx - 1, 0)]
			var dz := _mesh_heights[mini(gy + 1, _mesh_edge - 1) * _mesh_edge + gx] - _mesh_heights[maxi(gy - 1, 0) * _mesh_edge + gx]
			normals[index] = Vector3(-dx, 1.0, -dz).normalized()
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = vertices
	arrays[Mesh.ARRAY_NORMAL] = normals
	arrays[Mesh.ARRAY_COLOR] = colors
	arrays[Mesh.ARRAY_INDEX] = indices
	var terrain_mesh := ArrayMesh.new()
	terrain_mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	_terrain.mesh = terrain_mesh
	water_material.set_shader_parameter("depth_map", ImageTexture.create_from_image(depth))
	water_material.set_shader_parameter("world_size", float(world_size))


func _noise(x: int, y: int, salt: int) -> float:
	var mixed := ((x + 19 + salt) * 374761393 + (y + 37) * 668265263) & 0xffffffff
	mixed = ((mixed ^ (mixed >> 13)) * 1274126177) & 0xffffffff
	return float((mixed ^ (mixed >> 16)) & 65535) / 65535.0


func _material(color: Color, glow := 0.0) -> StandardMaterial3D:
	var material := StandardMaterial3D.new()
	material.albedo_color = color
	material.roughness = 1.0
	if glow > 0:
		material.emission_enabled = true
		material.emission = color
		material.emission_energy_multiplier = glow
	return material


func _overlay_material(color: Color) -> StandardMaterial3D:
	var material := _material(color)
	material.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	material.vertex_color_use_as_albedo = true
	material.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	material.cull_mode = BaseMaterial3D.CULL_DISABLED
	return material


func _part(mesh: Mesh, transform: Transform3D, color: Color, glow := 0.0) -> Dictionary:
	return {"mesh": mesh, "transform": transform, "material": _material(color, glow)}


func _placed(offset: Vector3, dimensions := Vector3.ONE) -> Transform3D:
	return Transform3D(Basis.from_scale(dimensions), offset)


func _gather_meshes(node: Node3D, parent: Transform3D, parts: Array) -> void:
	var transform := parent * node.transform
	if node is MeshInstance3D and node.mesh != null:
		parts.append({"mesh": node.mesh, "material": node.material_override, "transform": transform, "name": String(node.name)})
	for child in node.get_children():
		if child is Node3D:
			_gather_meshes(child, transform, parts)


func _asset_parts(key: String) -> Array:
	if _surfaces.has(key):
		return _surfaces[key]
	var parts: Array = []
	if MODELS.has(key):
		var path := "res://assets/models/world_assets/%s.glb" % MODELS[key][0]
		var scene := load(path) as PackedScene
		if scene != null:
			var root := scene.instantiate() as Node3D
			_gather_meshes(root, Transform3D.IDENTITY, parts)
			root.free()
			var bounds := AABB()
			for part in parts:
				var box: AABB = part.transform * part.mesh.get_aabb()
				bounds = box if bounds.size == Vector3.ZERO else bounds.merge(box)
			var center := bounds.get_center()
			var ratio := float(MODELS[key][1]) / maxf(0.001, bounds.size.y)
			var fit := _placed(-Vector3(center.x, bounds.position.y, center.z) * ratio, Vector3.ONE * ratio)
			for part in parts:
				part.transform = fit * part.transform
	elif key.begins_with("tree"):
		parts = _tree_parts(int(key.right(1)))
	elif key == "fire" or key == "campfire":
		var flame := CapsuleMesh.new()
		flame.radius = 0.15
		flame.height = 0.53
		flame.radial_segments = 6
		flame.rings = 3
		parts.append(_part(flame, _placed(Vector3(0, 0.34, 0)), Color("ff7b26"), 1.8))
		parts.append(_part(flame, _placed(Vector3(0.13, 0.21, -0.11), Vector3.ONE * 0.68), Color("ffbf4f"), 2.0))
		if key == "campfire":
			var rock := SphereMesh.new()
			rock.radial_segments = 6
			rock.rings = 3
			for i in range(6):
				var angle := i * TAU / 6.0
				parts.append(_part(rock, _placed(Vector3(cos(angle) * 0.34, 0.06, sin(angle) * 0.34), Vector3(0.28, 0.14, 0.25)), Color("675e50")))
	_surfaces[key] = parts
	return parts


func _tree_parts(kind: int) -> Array:
	var species := ["oak", "birch", "cherry"]
	var palette := [Color("778846"), Color("a79356"), Color("ab6868")]
	var models: Array = []
	var scene := load("res://assets/models/%s.glb" % species[kind]) as PackedScene
	var tree := scene.instantiate() as Node3D
	_gather_meshes(tree, Transform3D.IDENTITY, models)
	tree.free()
	var parts: Array = []
	var foliage := ShaderMaterial.new()
	foliage.shader = LEAVES_SHADER
	foliage.set_shader_parameter("foliage_mask", load("res://assets/models/foliage_sdf.png"))
	foliage.set_shader_parameter("leaf_color", palette[kind])
	foliage.set_shader_parameter("wind", _wind)
	_leaf_materials.append(foliage)
	var card := QuadMesh.new()
	card.size = Vector2(1.86, 1.71)
	var unit_scale := Transform3D(Basis.from_scale(Vector3.ONE * 0.34), Vector3.ZERO)
	for model in models:
		var placement: Transform3D = unit_scale * model.transform
		if String(model.name).begins_with("treeBody"):
			parts.append(_part(model.mesh, placement, Color("a99980") if kind == 1 else Color("68523d")))
		elif String(model.name).begins_with("treeLeaves"):
			var leaf_size: float = placement.basis.get_scale().x / 0.34
			for side in range(3):
				var angle := side * TAU / 3.0
				var tilt := Basis.from_euler(Vector3(1.0 if side == 2 else 0.25, angle, 0.07 * side))
				var anchor := Transform3D(tilt.scaled(Vector3.ONE * leaf_size), placement.origin)
				parts.append({"mesh": card, "transform": anchor, "material": foliage})
	return parts


func _collect_instance(groups: Dictionary, key: String, at: Vector3, angle: float, scale_value: float) -> void:
	if not groups.has(key):
		groups[key] = []
	groups[key].append(Transform3D(Basis(Vector3.UP, angle).scaled(Vector3.ONE * scale_value), at))


func _rebuild_props() -> void:
	for child in _props.get_children():
		_props.remove_child(child)
		child.queue_free()
	var groups := {}
	var fires: Array[Vector3] = []
	for y in range(world_size):
		for x in range(world_size):
			var key := ""
			var height := 1.0
			match tile_code(x, y):
				5:
					var variety := _noise(x, y, 14)
					key = "tree0" if variety < 0.72 else ("tree1" if variety < 0.93 else "tree2")
					height = 0.77 + _noise(x, y, 7) * 0.68
				6: key = "stump"
				7: key = "berry"
				8: key = "poison"
				9: key = "burnt"
				10: key = "ash"
				11: key = "campfire"
				19: key = "empty_berry"
				20: key = "empty_poison"
			if key.is_empty():
				continue
			var at := tile_position(x, y)
			_collect_instance(groups, key, at, _noise(x, y, 31) * TAU, height)
			if key == "burnt":
				_collect_instance(groups, "fire", at + Vector3.UP * 1.25, 0.0, 1.22)
			if key == "burnt" or key == "campfire":
				fires.append(at)
	for rock in imported_grid.get("rocks", []):
		var at := Vector3(float(rock.x), surface_y(float(rock.x), float(rock.z)), float(rock.z))
		_collect_instance(groups, "rock%d" % int(rock.variant), at, float(int(rock.seed) % 360), float(rock.scaleMul))
	for key in groups:
		for part in _asset_parts(key):
			var batch := MultiMesh.new()
			batch.transform_format = MultiMesh.TRANSFORM_3D
			batch.mesh = part.mesh
			batch.instance_count = groups[key].size()
			for i in range(batch.instance_count):
				batch.set_instance_transform(i, groups[key][i] * part.transform)
			var visual := MultiMeshInstance3D.new()
			visual.multimesh = batch
			visual.material_override = part.material
			_props.add_child(visual)
	for at in fires.slice(0, 16):
		var light := OmniLight3D.new()
		light.position = at + Vector3.UP * 0.75
		light.light_color = Color("ff9d43")
		light.light_energy = 1.3
		light.omni_range = 4.25
		_props.add_child(light)


func _rebuild_grass() -> void:
	if grass_quality == 0:
		_grass.multimesh = null
		return
	var tuft := SurfaceTool.new()
	tuft.begin(Mesh.PRIMITIVE_TRIANGLES)
	for i in range(4):
		var angle := TAU * float(i) / 4.0
		var side := Vector3(cos(angle), 0, sin(angle))
		var base := side * (0.065 + 0.012 * i)
		for vertex in [base - side * 0.023, base + side * 0.023, base * 2.2 + Vector3.UP * (0.15 + 0.04 * i)]:
			tuft.set_color(Color("596031") if vertex.y == 0 else Color("9caa63"))
			tuft.add_vertex(vertex)
	tuft.generate_normals()
	var points: Array[Transform3D] = []
	for y in range(world_size):
		for x in range(world_size):
			var code := tile_code(x, y)
			if code == 0 or code == 1 or code == 3 or code == 4 or _noise(x, y, 76) < 0.17:
				continue
			for i in range(grass_quality * 3):
				var at := tile_position(x + (_noise(x, y, i + 19) - 0.5) * 0.94, y + (_noise(x, y, i + 60) - 0.5) * 0.94)
				var factor := 0.66 + _noise(x, y, i + 54) * 1.12
				points.append(Transform3D(Basis(Vector3.UP, _noise(x, y, i + 12) * TAU).scaled(Vector3.ONE * factor), at))
	var batch := MultiMesh.new()
	batch.transform_format = MultiMesh.TRANSFORM_3D
	batch.mesh = tuft.commit()
	batch.instance_count = points.size()
	for i in range(points.size()):
		batch.set_instance_transform(i, points[i])
	_grass.multimesh = batch


func _make_marker(color: Color, radius: float) -> MeshInstance3D:
	var marker := MeshInstance3D.new()
	var ring := TorusMesh.new()
	ring.inner_radius = radius * 0.87
	ring.outer_radius = radius
	ring.rings = 24
	ring.ring_segments = 6
	marker.mesh = ring
	marker.material_override = _overlay_material(color)
	marker.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	marker.hide()
	add_child(marker)
	return marker


func mark_tile(tile: Vector2i, start := false) -> void:
	var marker := _marker if start else _selection
	marker.visible = tile.x >= 0 and tile.y >= 0
	if marker.visible:
		marker.position = tile_position(tile.x, tile.y) + Vector3.UP * 0.09


func _make_rain() -> GPUParticles3D:
	var rain := GPUParticles3D.new()
	rain.amount = 1600
	rain.lifetime = 1.7
	rain.visibility_aabb = AABB(Vector3(-22, -20, -22), Vector3(44, 42, 44))
	var process := ParticleProcessMaterial.new()
	process.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	process.emission_box_extents = Vector3(17, 1.4, 17)
	process.direction = Vector3(0.12, -1.0, 0.14).normalized()
	process.spread = 2.0
	process.initial_velocity_min = 9.5
	process.initial_velocity_max = 13.0
	process.gravity = Vector3(0, -1, 0)
	rain.process_material = process
	var streak := BoxMesh.new()
	streak.size = Vector3(0.012, 0.41, 0.012)
	streak.material = _overlay_material(Color(0.67, 0.79, 0.82, 0.48))
	rain.draw_pass_1 = streak
	rain.emitting = false
	add_child(rain)
	return rain


func _prepare_animations() -> void:
	if player == null:
		return
	for animation_name in player.get_animation_list():
		var animation := player.get_animation(animation_name)
		for track in range(animation.get_track_count()):
			if animation.track_get_type(track) != Animation.TYPE_POSITION_3D:
				continue
			if not String(animation.track_get_path(track)).contains("Hips") or animation.track_get_key_count(track) == 0:
				continue
			var first: Vector3 = animation.track_get_key_value(track, 0)
			for key in range(animation.track_get_key_count(track)):
				var value: Vector3 = animation.track_get_key_value(track, key)
				animation.track_set_key_value(track, key, Vector3(first.x, value.y, first.z))


func configure(settings: Dictionary) -> void:
	var quality := int(settings.get("quality", 2))
	if quality != grass_quality:
		grass_quality = quality
		if world_size > 0:
			_rebuild_grass()
	sun.shadow_enabled = settings.get("shadows", true)
	atmosphere.fog_enabled = settings.get("fog", true)
	atmosphere.glow_enabled = settings.get("bloom", false)
	season = settings.get("weather", "auto")
	_wind = float(settings.get("wind", 0.5))
	grass_material.set_shader_parameter("wind", _wind)
	water_material.set_shader_parameter("wave_strength", _wind)
	for material in _leaf_materials:
		material.set_shader_parameter("wind", _wind)
	show_sight = settings.get("sight", false)
	show_collision = settings.get("collision", false)


func update_view(state: Dictionary, dt: float, motion := true, speed := 1.0) -> void:
	if state.is_empty() or world_size == 0:
		return
	var point := tile_position(float(state.x), float(state.y))
	var delta := point - avatar.position
	if delta.length() > 5.0:
		avatar.position = point
	elif motion:
		avatar.position = avatar.position.move_toward(point, dt * maxf(1.22, speed * 0.98))
	if state.has("yaw"):
		avatar.rotation.y = lerp_angle(avatar.rotation.y, float(state.yaw), 1.0 - exp(-dt * 16.0))
	elif delta.length_squared() > 0.013:
		avatar.rotation.y = lerp_angle(avatar.rotation.y, atan2(delta.x, delta.z), 1.0 - exp(-dt * 9.0))
	avatar.visible = show_avatar
	torch.visible = state.get("torch", false)
	if player != null:
		var key := _animation_for(state, delta.length())
		if key != _current_animation and player.has_animation(key):
			_current_animation = key
			var clip := player.get_animation(key)
			var looping := animation_loop if not animation_override.is_empty() else key in ["idle", "walk", "run", "sickWalk", "feelCold", "alertLook"]
			clip.loop_mode = Animation.LOOP_LINEAR if looping else Animation.LOOP_NONE
			var playback_speed := 1.0
			if state.has("yaw") and key in ["pick", "eat", "drink"]:
				playback_speed = clip.length / 2.0
			player.play(key, 0.15, playback_speed)
		player.speed_scale = 1.0 if motion else 0.0
	if follow:
		_target = avatar.position + Vector3.UP * 0.48
		focus = focus.lerp(_target, 1.0 - exp(-dt * 6.5))
	if orbit and motion:
		heading += dt * 0.09
	_update_camera(dt)
	if motion:
		_visual_time += dt
	water_material.set_shader_parameter("water_time", _visual_time)
	grass_material.set_shader_parameter("wind_time", _visual_time)
	for material in _leaf_materials:
		material.set_shader_parameter("wind_time", _visual_time)
	_pending_flash = maxf(0, _pending_flash - dt * 2.5)
	_set_weather(float(state.hours), state.get("rain", false))
	_update_overlay(state)


func _animation_for(state: Dictionary, remaining: float) -> String:
	if not animation_override.is_empty():
		return animation_override
	match String(state.action):
		"dead": return "die"
		"sleep": return "sleep"
		"drink": return "drink"
		"eat": return "eat"
		"craft", "gather": return "pick"
	if state.get("moving", false) or remaining > 0.18:
		if state.get("sick", false):
			return "sickWalk"
		return "run" if state.get("sprint", false) else "walk"
	return "idle"


func force_animation(key: String, looping := false) -> void:
	animation_override = key
	animation_loop = looping
	_current_animation = ""


func camera_direction(input: Vector2) -> Vector2:
	var forward := -camera.global_basis.z
	var right := camera.global_basis.x
	var value := Vector2(forward.x, forward.z).normalized() * input.y + Vector2(right.x, right.z).normalized() * input.x
	return value.limit_length()


func pan(relative: Vector2) -> void:
	follow = false
	focus += Vector3(camera_direction(Vector2(-relative.x, relative.y)).x, 0, camera_direction(Vector2(-relative.x, relative.y)).y) * minf(relative.length(), 120.0) * zoom * 0.0018


func turn(relative: Vector2) -> void:
	heading -= relative.x * 0.008
	pitch = clampf(pitch + relative.y * 0.007, 0.22, 1.43)


func _update_camera(dt: float, instant := false) -> void:
	var offset := Vector3(sin(heading) * cos(pitch), sin(pitch), cos(heading) * cos(pitch)) * zoom
	var target_position := focus + offset
	camera.position = target_position if instant else camera.position.lerp(target_position, 1.0 - exp(-dt * 13.0))
	camera.look_at(focus)


func pick_ground(screen: Vector2) -> Vector2:
	var origin := camera.project_ray_origin(screen)
	var ray := camera.project_ray_normal(screen)
	if world_size == 0 or ray.y > -0.025:
		return Vector2(-1, -1)
	var low := maxf(0, (origin.y - 2.6) / -ray.y)
	var high := (origin.y - WATER_Y) / -ray.y
	if high <= low:
		return Vector2(-1, -1)
	for iteration in range(12):
		var mid := (low + high) * 0.5
		var probe := origin + ray * mid
		if probe.y > surface_y(probe.x, probe.z):
			low = mid
		else:
			high = mid
	var point := origin + ray * high
	if point.x < 0 or point.z < 0 or point.x >= world_size or point.z >= world_size:
		return Vector2(-1, -1)
	return Vector2(point.x - 0.5, point.z - 0.5)


func _set_weather(hours: float, natural_rain: bool) -> void:
	var rain := natural_rain if season == "auto" else season in ["rain", "thunder", "storm"]
	if absf(hours - _last_weather_hour) > 0.009 or rain != _last_rain or season != _last_preview:
		_last_weather_hour = hours
		_last_rain = rain
		_last_preview = season
		var hour := fposmod(hours, 24.0)
		var day := smoothstep(5.0, 7.7, hour) * (1.0 - smoothstep(17.2, 20.0, hour))
		var twilight := maxf(0, 1.0 - minf(absf(hour - 6.3), absf(hour - 18.4)) * 0.49)
		var cloud := 0.61 if rain else (0.31 if season == "cloudy" else 0.0)
		_clear_color = Color("172337").lerp(Color("91aba9"), day).lerp(Color("de9d73"), twilight * 0.63).lerp(Color("485462"), cloud)
		_light_color = Color("91a7da").lerp(Color("fff0cc"), day).lerp(Color("ffad6d"), twilight * 0.8)
		sky_material.sky_top_color = _clear_color.darkened(0.32)
		sky_material.sky_horizon_color = _clear_color
		sky_material.ground_horizon_color = _clear_color
		sky_material.ground_bottom_color = _clear_color.darkened(0.27)
		atmosphere.ambient_light_color = Color("798fcd").lerp(Color("e2eadf"), day)
		atmosphere.ambient_light_energy = (0.20 + day * 0.29) * (1.0 - cloud * 0.30)
		atmosphere.fog_light_color = _clear_color
		sun.rotation_degrees = Vector3(-24 - day * 24, -38.0 - 44 * hour / 24, 0)
		_sun_energy = (0.11 + day * 0.46 + twilight * 0.20) * (1.0 - cloud * 0.58)
	weather_rain.emitting = rain
	weather_rain.position = focus + Vector3(0, 12, 0)
	sun.light_color = _light_color.lerp(Color("eff5ff"), _pending_flash)
	sun.light_energy = _sun_energy + _pending_flash * 0.9


func flash(tile: Vector2i) -> void:
	_pending_flash = 1.0
	if tile.x < 0:
		return
	var bolt := MeshInstance3D.new()
	var mesh := ImmediateMesh.new()
	mesh.surface_begin(Mesh.PRIMITIVE_LINES, _overlay_material(Color("fff4cf")))
	var point := tile_position(tile.x, tile.y)
	for i in range(7):
		mesh.surface_add_vertex(point)
		point += Vector3((_noise(tile.x, tile.y, i) - 0.5) * 1.5, 1.28, 0.12)
		mesh.surface_add_vertex(point)
	mesh.surface_end()
	bolt.mesh = mesh
	add_child(bolt)
	get_tree().create_timer(0.22).timeout.connect(bolt.queue_free)


func _update_overlay(state: Dictionary) -> void:
	_overlay.visible = show_sight or show_collision
	if not _overlay.visible:
		return
	var stamp := "%s:%s:%s:%s" % [state.tileX, state.tileY, show_sight, show_collision]
	if _overlay_stamp == stamp:
		return
	_overlay_stamp = stamp
	var mesh := ImmediateMesh.new()
	mesh.surface_begin(Mesh.PRIMITIVE_LINES)
	if show_sight:
		for tile in state.get("visible", []):
			_draw_tile(mesh, int(tile.x), int(tile.y), Color(0.45, 1, 0.77, 0.72))
	if show_collision:
		for y in range(maxi(0, int(state.tileY) - 8), mini(world_size, int(state.tileY) + 9)):
			for x in range(maxi(0, int(state.tileX) - 8), mini(world_size, int(state.tileX) + 9)):
				if tile_code(x, y) in [0, 3, 4, 5, 9, 11]:
					_draw_tile(mesh, x, y, Color(1, 0.36, 0.28, 0.75))
	mesh.surface_end()
	_overlay.mesh = mesh


func _draw_tile(mesh: ImmediateMesh, x: int, y: int, color: Color) -> void:
	var center := tile_position(x, y) + Vector3.UP * 0.07
	var corners := [Vector3(-0.46, 0, -0.46), Vector3(0.46, 0, -0.46), Vector3(0.46, 0, 0.46), Vector3(-0.46, 0, 0.46)]
	for i in range(4):
		mesh.surface_set_color(color)
		mesh.surface_add_vertex(center + corners[i])
		mesh.surface_add_vertex(center + corners[(i + 1) % 4])
