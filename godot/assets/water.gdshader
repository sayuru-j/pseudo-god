shader_type spatial;
render_mode cull_disabled, diffuse_burley;

uniform sampler2D depth_map : filter_linear, repeat_disable;
uniform float world_size = 120.0;
uniform float water_time = 0.0;
uniform float wave_strength = 0.6;
uniform vec3 deep : source_color = vec3(0.06, 0.26, 0.33);
uniform vec3 shallow : source_color = vec3(0.29, 0.60, 0.54);
varying vec2 point;

void vertex() {
	point = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xz;
}

void fragment() {
	vec2 uv = point / world_size;
	float depth = 1.0;
	if (uv.x >= 0.0 && uv.y >= 0.0 && uv.x <= 1.0 && uv.y <= 1.0) {
		depth = texture(depth_map, uv).r;
	}
	float a = sin(dot(point, vec2(5.1, 2.8)) + water_time * 1.25);
	float b = sin(dot(point, vec2(1.6, -7.3)) - water_time * 1.65);
	float ripple = a * b * 0.5 + 0.5;
	float foam = smoothstep(0.73, 0.99, ripple) * (1.0 - smoothstep(0.06, 0.29, depth));
	ALBEDO = mix(shallow, deep, smoothstep(0.0, 0.84, depth));
	ALBEDO = mix(ALBEDO, vec3(0.53, 0.76, 0.68), foam * 0.50);
	ALBEDO *= 0.93 + 0.12 * ripple;
	ROUGHNESS = 0.35;
	SPECULAR = 0.27;
	NORMAL_MAP = vec3(0.5 + a * 0.08 * wave_strength, 0.5 + b * 0.08 * wave_strength, 1.0);
}
