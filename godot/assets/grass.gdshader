shader_type spatial;
render_mode cull_disabled, diffuse_burley, specular_disabled;

uniform float wind = 0.5;
uniform float wind_time = 0.0;

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	float gust = sin(wind_time * 2.5 + origin.x * 1.4 + origin.z * 0.7);
	VERTEX.x += (gust + 0.42) * VERTEX.y * wind * 0.36;
	VERTEX.z += cos(wind_time * 2.1 + origin.z) * VERTEX.y * wind * 0.2;
	float clump = sin(origin.x * 1.4 + sin(origin.z * 1.8)) * cos(origin.z * 1.1);
	COLOR.rgb *= mix(vec3(0.89, 0.87, 0.76), vec3(1.08, 1.05, 1.0), clump * 0.5 + 0.5);
}

void fragment() {
	NORMAL = normalize(mat3(VIEW_MATRIX) * vec3(0.0, 1.0, 0.0));
	ALBEDO = COLOR.rgb;
	ROUGHNESS = 1.0;
}
