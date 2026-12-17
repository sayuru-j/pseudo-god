shader_type spatial;
render_mode cull_disabled, diffuse_burley;

uniform sampler2D depth_map : filter_linear, repeat_disable;
uniform float world_size = 120.0;
uniform float water_time = 0.0;
uniform float wave_strength = 0.6;
uniform vec3 deep : source_color = vec3(0.065, 0.29, 0.37);
uniform vec3 shallow : source_color = vec3(0.32, 0.59, 0.59);
varying vec2 point;

void vertex() {
	point = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xz;
}

void fragment() {
	vec2 uv = (point * 2.0 + 0.5) / (world_size * 2.0 + 1.0);
	float depth = 1.0;
	if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) {
		depth = max(0.0, texture(depth_map, uv).r);
	}
	float time = water_time * (0.4 + wave_strength);
	float a = sin(dot(point, vec2(3.2, 6.8)) + time * 1.25);
	float b = sin(dot(point, vec2(1.6, -7.3)) - time * 1.65);
	float c = sin(dot(point, vec2(5.8, 11.1)) + a + b + time);
	float ripple = sin(point.y * 31.0 + point.x * 8.0 + 2.5 * c + time * 2.8);
	float crest = 0.014 + 0.01 * c + 0.009 * sin(a + time * 1.7);
	float foam = (1.0 - smoothstep(crest, crest + 0.014, depth)) * (0.72 + 0.28 * ripple);
	float shimmer = smoothstep(0.65, 0.97, ripple) * smoothstep(0.34, 0.94, a * b + c * 0.35);
	ALBEDO = mix(shallow, deep, smoothstep(0.0, 0.58, depth + c * 0.025));
	ALBEDO *= 0.94 + 0.07 * a * b + 0.035 * ripple;
	ALBEDO = mix(ALBEDO, vec3(0.93, 0.95, 0.81), max(foam, shimmer * 0.74));
	ROUGHNESS = 0.29;
	SPECULAR = 0.36;
	NORMAL_MAP = vec3(0.5 + (a + c) * 0.07 * wave_strength, 0.5 + b * 0.12 * wave_strength, 1.0);
}
