shader_type spatial;
render_mode diffuse_burley, specular_disabled;

varying vec3 world_position;
uniform vec3 actor;
uniform float actor_shadow = 0.0;

void vertex() {
	world_position = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

float grain(vec2 point) {
	vec3 p = fract(point.xyx * vec3(0.1031, 0.1030, 0.0973));
	p += dot(p, p.yzx + 33.33);
	return fract((p.x + p.y) * p.z);
}

float wash(vec2 pos) {
	vec2 cell = floor(pos);
	vec2 f = smoothstep(vec2(0.0), vec2(1.0), fract(pos));
	return mix(mix(grain(cell), grain(cell + vec2(1, 0)), f.x),
		mix(grain(cell + vec2(0, 1)), grain(cell + 1.0), f.x), f.y);
}

void fragment() {
	vec2 p = world_position.xz;
	float cloud = wash(p * 0.31 + wash(p * 1.25) * 0.53);
	float dabs = wash(p * vec2(4.0, 6.1) + wash(p * 12.0));
	float flecks = wash(p * 29.0);
	float contact = 1.0 - actor_shadow * 0.48 * exp(-9.0 * dot(p - actor.xz, p - actor.xz));
	float wet = smoothstep(0.025, 0.21, world_position.y + dabs * 0.055);
	ALBEDO = COLOR.rgb * (0.81 + 0.24 * cloud + 0.12 * dabs + 0.048 * flecks);
	ALBEDO *= contact * mix(vec3(0.55, 0.63, 0.70), vec3(1.0), wet);
	ROUGHNESS = 1.0;
}
