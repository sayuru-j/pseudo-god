shader_type spatial;
render_mode diffuse_burley, specular_disabled;

varying vec3 world_position;

void vertex() {
	world_position = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

float grain(vec2 point) {
	return fract(sin(dot(point, vec2(127.1, 311.7))) * 43758.5453);
}

void fragment() {
	float broad = grain(floor(world_position.xz * 9.0));
	float fine = grain(floor(world_position.xz * 43.0));
	ALBEDO = COLOR.rgb * (0.88 + 0.17 * broad + 0.09 * fine);
	ROUGHNESS = 1.0;
}
