shader_type spatial;
render_mode cull_disabled, diffuse_burley, specular_disabled;

uniform sampler2D foliage_mask : filter_linear_mipmap, repeat_disable;
uniform vec4 leaf_color : source_color = vec4(0.45, 0.52, 0.28, 1.0);
uniform float wind = 0.5;
uniform float wind_time = 0.0;
varying vec3 island_point;

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	VERTEX.x += sin(2.65 * wind_time + origin.x * 1.84 + origin.z * 0.71) * 0.07 * wind;
	island_point = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	float mask = texture(foliage_mask, UV).r;
	if (mask < 0.14) {
		discard;
	}
	float variation = 0.9 + 0.15 * sin(island_point.x * 5.7 + island_point.z * 4.2);
	ALBEDO = leaf_color.rgb * (0.75 + 0.32 * mask) * variation;
	ROUGHNESS = 1.0;
}
