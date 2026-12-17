shader_type spatial;
render_mode cull_disabled, diffuse_burley, specular_disabled;

uniform float wind = 0.5;
uniform float wind_time = 0.0;

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	VERTEX.x += sin(wind_time * 3.6 + origin.x * 0.9 + origin.z * 0.6) * VERTEX.y * wind * 0.32;
	VERTEX.z += cos(wind_time * 2.1 + origin.z) * VERTEX.y * wind * 0.2;
}

void fragment() {
	ALBEDO = COLOR.rgb;
	ROUGHNESS = 1.0;
}
