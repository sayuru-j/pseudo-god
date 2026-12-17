shader_type spatial;
render_mode unshaded, cull_disabled, blend_add, depth_draw_never, fog_disabled;

uniform float clock = 0.0;
uniform float night = 0.0;
uniform float wind = 0.5;
varying float pulse;

void vertex() {
	float phase = float(INSTANCE_ID) * 2.397;
	vec3 center = MODEL_MATRIX[3].xyz;
	center.x += sin(phase + clock * 0.84) * (0.19 + wind);
	center.y += 0.23 * sin(clock * 0.67 + phase * 3.7);
	center.z += cos(phase + clock * 0.35) * 0.43;
	pulse = smoothstep(-0.58, 1.0, sin(phase + clock * 1.5));
	float size = mix(0.085, 0.17, night) * (0.68 + 0.32 * pulse);
	POSITION = PROJECTION_MATRIX * (VIEW_MATRIX * vec4(center, 1.0) + vec4(VERTEX.xy * size, 0.0, 0.0));
}

void fragment() {
	float r = length(UV - 0.5);
	float strength = exp(-r * r * 155.0) + 0.22 * (1.0 - smoothstep(0.0, 0.5, r));
	ALBEDO = mix(vec3(1.0, 0.89, 0.64), vec3(1.0, 0.75, 0.26), night);
	ALPHA = strength * pulse * mix(0.52, 1.0, night);
}
