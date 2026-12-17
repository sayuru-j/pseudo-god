shader_type spatial;
render_mode unshaded, cull_disabled;
uniform float clock = 0.0;
varying float heat;

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	float phase = origin.x * 15.0 + origin.z * 21.0 + clock * 10.0;
	heat = smoothstep(-0.16, 0.22, VERTEX.y);
	VERTEX.xz *= 1.0 - heat * 0.92;
	VERTEX.x += (0.04 * sin(phase) + 0.045 * cos(phase * 1.6)) * heat;
	VERTEX.y += (0.15 + 0.093 * sin(phase * 0.7)) * heat;
}

void fragment() {
	ALBEDO = mix(vec3(1.0, 0.96, 0.52), vec3(1.0, 0.24, 0.035), heat);
}
