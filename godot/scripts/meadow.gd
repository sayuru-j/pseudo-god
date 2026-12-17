extends RefCounted

# A solid core keeps distant crowns opaque. Individual leaves break up
# the silhouette and share the rounded crown's lighting.
static func crown(seed_value: int) -> ArrayMesh:
	var rng := RandomNumberGenerator.new()
	rng.seed = seed_value
	var mesh := SurfaceTool.new()
	mesh.begin(Mesh.PRIMITIVE_TRIANGLES)
	var core := SphereMesh.new()
	core.radial_segments = 10
	core.rings = 6
	var arrays := core.get_mesh_arrays()
	for index in arrays[Mesh.ARRAY_INDEX]:
		var normal: Vector3 = arrays[Mesh.ARRAY_NORMAL][index]
		mesh.set_normal(normal)
		mesh.set_color(Color("c2a083").lerp(Color("fff7e1"), normal.y * 0.5 + 0.5))
		mesh.add_vertex(normal * 0.76)
	for i in range(340):
		var y := 1.0 - (i + 0.5) / 170.0
		var radius := sqrt(1.0 - y * y)
		var outward := Vector3(radius * cos(i * 2.4), y, radius * sin(i * 2.4))
		var center := outward * rng.randf_range(0.755, 0.85)
		var axis := outward.cross(Vector3.UP).normalized().rotated(outward, rng.randf_range(-1.1, 1.1))
		var tip := (axis.cross(outward) * 0.75 + outward * rng.randf_range(0.1, 0.95)) * rng.randf_range(0.10, 0.17)
		var side := axis * rng.randf_range(0.038, 0.074)
		mesh.set_color(Color("dbb892").lerp(Color.WHITE, rng.randf()))
		mesh.set_normal((outward + Vector3.UP * 0.33 + axis * rng.randf_range(-0.4, 0.4)).normalized())
		for point in [-tip, side, tip, -tip, tip, -side]:
			mesh.add_vertex(center + point)
	mesh.index()
	var data := mesh.commit_to_arrays()
	# The first triangles form the opaque core, sufficient for distant crowns.
	var indices: PackedInt32Array = data[Mesh.ARRAY_INDEX]
	var core_count: int = arrays[Mesh.ARRAY_INDEX].size()
	var lods := {0.045: indices.slice(0, core_count + 900), 0.095: indices.slice(0, core_count)}
	var result := ArrayMesh.new()
	result.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, data, [], lods)
	return result


static func tuft() -> ArrayMesh:
	var mesh := SurfaceTool.new()
	mesh.begin(Mesh.PRIMITIVE_TRIANGLES)
	mesh.set_normal(Vector3.UP)
	for i in range(13):
		var angle := 2.4 * i
		var lean := Vector3(cos(angle), 0, sin(angle))
		var base := lean * (0.016 + 0.013 * i) - Vector3.UP * 0.02
		var width := lean.cross(Vector3.UP) * 0.013
		var tip := base + lean * (0.035 + 0.007 * i) + Vector3.UP * (0.18 + 0.022 * (i % 6))
		mesh.set_color(Color("816336"))
		mesh.add_vertex(base - width)
		mesh.add_vertex(base + width)
		mesh.set_color(Color("ebc778") if i % 3 else Color("dcc474"))
		mesh.add_vertex(tip)
	return mesh.commit()


static func flowers(tint: Color) -> ArrayMesh:
	var mesh := SurfaceTool.new()
	mesh.begin(Mesh.PRIMITIVE_TRIANGLES)
	mesh.set_normal(Vector3.UP)
	for i in range(7):
		var side := Vector3(cos(i * 2.4), 0, sin(i * 2.4))
		var base := side * (0.05 + 0.045 * i)
		var tip := base * 1.16 + Vector3.UP * (0.23 + 0.043 * (i % 4))
		var width := side.cross(Vector3.UP) * 0.011
		mesh.set_color(Color("767338"))
		for point in [base - width, base + width, tip, base - side * 0.01, base + side * 0.01, tip]:
			mesh.add_vertex(point)
		for j in range(5):
			var petal := side.rotated(Vector3.UP, TAU * j / 5.0)
			var edge := petal.cross(Vector3.UP) * 0.028
			var end := tip + petal * 0.053 + Vector3.UP * 0.022
			mesh.set_color(Color("ffab35"))
			mesh.add_vertex(tip)
			mesh.set_color(tint)
			mesh.add_vertex(end - edge)
			mesh.add_vertex(end + edge)
	return mesh.commit()


static func litter() -> ArrayMesh:
	var mesh := SurfaceTool.new()
	mesh.begin(Mesh.PRIMITIVE_TRIANGLES)
	mesh.set_normal(Vector3.UP)
	for i in range(17):
		var angle := 2.4 * i
		var offset := Vector3(cos(angle), 0, sin(angle)) * (0.025 * i)
		var tip := Vector3(0.067, 0.008, 0).rotated(Vector3.UP, angle * 4.3)
		var edge := tip.cross(Vector3.UP) * 0.48
		mesh.set_color([Color("c15629"), Color("e49132"), Color("a45d2d"), Color("eabe62")][i % 4])
		for point in [-tip, edge, tip, -tip, tip, -edge]:
			mesh.add_vertex(offset + point + Vector3.UP * 0.021)
	return mesh.commit()
