shader_type spatial;
render_mode unshaded, fog_disabled, depth_draw_never, depth_test_disabled, cull_disabled;

uniform sampler2D scene : hint_screen_texture, filter_linear, repeat_disable;
uniform sampler2D depth : hint_depth_texture, filter_nearest, repeat_disable;
uniform float focal_distance = 14.0;
uniform float night = 0.0;
uniform bool soften = true;
uniform bool bloom = true;

void vertex() {
	POSITION = vec4(VERTEX.xy, 1.0, 1.0);
}

void fragment() {
	vec2 uv = SCREEN_UV;
	float z = textureLod(depth, uv, 0.0).r;
	// Compatibility uses OpenGL clip coordinates.
	vec4 view = INV_PROJECTION_MATRIX * vec4(vec3(uv, z) * 2.0 - 1.0, 1.0);
	float distance_to_lens = -view.z / view.w;
	float defocus = abs(1.0 - focal_distance / max(0.1, distance_to_lens));
	float blur = soften ? smoothstep(0.105, 0.5, defocus) : 0.0;
	vec2 pixel = vec2(VIEWPORT_SIZE.y / VIEWPORT_SIZE.x, 1.0) / 720.0;
	vec3 color = textureLod(scene, uv, 0.0).rgb;
	vec3 glow = vec3(0.0);
	// A spiral aperture also works on Compatibility backends without screen mipmaps.
	if (blur > 0.01 || bloom) {
		vec2 axis = vec2(1.0, 0.0);
		vec3 sum = vec3(0.0);
		for (int i = 1; i <= 16; i++) {
			axis = mat2(vec2(-0.73737, 0.67549), vec2(-0.67549, -0.73737)) * axis;
			vec2 delta = axis * sqrt(float(i)) * pixel;
			if (blur > 0.01) {
				sum += textureLod(scene, uv + delta * 1.16 * blur, 0.0).rgb;
			}
			if (bloom && i <= 8) {
				glow += max(textureLod(scene, uv + delta * 3.0, 0.0).rgb - 0.64, vec3(0.0));
			}
		}
		color = mix(color, sum / 16.0, smoothstep(0.01, 0.24, blur)) + glow * 0.022;
	}
	float light = dot(color, vec3(0.25, 0.62, 0.13));
	vec3 blue = vec3(0.34, 0.62, 1.44) * light;
	float fire = smoothstep(0.07, 0.34, color.r - color.b);
	color = mix(color, blue, night * (1.0 - fire) * 0.64);
	color += mix(vec3(0.048, 0.026, 0.046), vec3(0.018, 0.033, 0.10), night) * (1.0 - light);
	vec2 edge = (uv - 0.5) * 2.0;
	ALBEDO = color * (1.025 - 0.082 * dot(edge, edge));
}
