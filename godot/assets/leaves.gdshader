shader_type spatial;
render_mode cull_disabled, diffuse_lambert_wrap, specular_disabled;

uniform vec4 leaf_color : source_color;
uniform vec3 target;
uniform bool cutaway = false;
uniform float wind = 0.5;
uniform float wind_time = 0.0;
varying vec3 crown_normal;

void vertex() {
	vec3 origin = MODEL_MATRIX[3].xyz;
	// Pull crowns out of the sightline between the camera and the player.
	if (cutaway) {
		vec3 ray = CAMERA_POSITION_WORLD - target;
		float t = clamp(dot(origin - target, ray) / max(dot(ray, ray), 0.001), 0.0, 1.0);
		float clearance = distance(origin, target + ray * t);
		VERTEX *= smoothstep(0.88, 2.6, clearance);
	}
	float phase = origin.x * 1.84 + origin.z * 0.71;
	float sway = sin(2.15 * wind_time + phase);
	VERTEX.x += (sway + 0.24 * sin(4.3 * wind_time + phase + VERTEX.z * 7.0)) * 0.085 * wind;
	crown_normal = mat3(VIEW_MATRIX * MODEL_MATRIX) * NORMAL;
	COLOR.rgb *= mix(vec3(0.86, 0.68, 0.62), vec3(1.06, 1.08, 1.01), fract(phase * 26.09));
}

void fragment() {
	NORMAL = normalize(crown_normal);
	ALBEDO = leaf_color.rgb * COLOR.rgb;
	ROUGHNESS = 1.0;
}
