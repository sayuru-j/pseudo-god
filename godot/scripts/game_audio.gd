extends Node

const ACTION_SOUNDS := {
	"walk": "the man - walking - hfff.mp3", "run": "the man - running - hhh.mp3",
	"gather": "the man - picking - hmmm.mp3", "drink": "the man - drinking - ahhh.mp3",
	"eat": "the man - eating - hmmm.mp3", "sleep": "the man - sleeping - yawn.mp3",
}

var muted := false
var voice: AudioStreamPlayer
var effects: AudioStreamPlayer
var ambience: AudioStreamPlayer
var music: AudioStreamPlayer
var rain: AudioStreamPlayer
var _actor: AudioStreamPlayer
var _actor_action := ""
var _scene := ""
var _wind := ""
var _fade: Tween


func _ready() -> void:
	voice = _add_player(0)
	effects = _add_player(-6)
	effects.max_polyphony = 4
	ambience = _add_player(-14)
	music = _add_player(-13)
	rain = _add_player(-17)
	_actor = _add_player(-12)


func _add_player(db: float) -> AudioStreamPlayer:
	var player := AudioStreamPlayer.new()
	player.volume_db = db
	add_child(player)
	return player


func set_muted(value: bool) -> void:
	muted = value
	AudioServer.set_bus_mute(0, value)


func stream_for(relative: String) -> AudioStream:
	if relative.is_empty():
		return null
	var path := "res://assets/" + relative.uri_decode().trim_prefix("/")
	if not ResourceLoader.exists(path):
		return null
	return load(path) as AudioStream


func talk(relative: String) -> float:
	voice.stop()
	var stream := stream_for(relative)
	if stream == null:
		return 0.0
	voice.stream = stream
	voice.play()
	return stream.get_length()


func effect(relative: String) -> void:
	var stream := stream_for(relative)
	if stream != null:
		effects.stream = stream
		effects.play()


func _loop(player: AudioStreamPlayer, relative: String) -> void:
	var source := stream_for(relative)
	if source == null:
		player.stop()
		return
	var stream := source.duplicate() as AudioStream
	if stream is AudioStreamMP3:
		stream.loop = true
	player.stream = stream
	player.play()


func scene_mode(mode: String) -> void:
	if _scene == mode:
		return
	_scene = mode
	_wind = ""
	_actor_action = ""
	if mode == "menu":
		_loop(music, "sounds/main_menu/main_menu_music.mp3")
		_loop(ambience, "sounds/main_menu/main_menu_ambience.mp3")
	else:
		music.stop()
		effect("sounds/main_menu/game_start.mp3")
	if rain.playing:
		rain.stop()


func update_conditions(hours: float, raining: bool, frozen: bool) -> void:
	voice.stream_paused = frozen
	if _scene == "menu":
		return
	var hour := fposmod(hours, 24.0)
	var phase := "night"
	if hour >= 5.0 and hour < 8.0:
		phase = "dawn"
	elif hour >= 8.0 and hour < 17.5:
		phase = "day"
	elif hour >= 17.5 and hour < 19.5:
		phase = "dusk"
	if _wind != phase:
		_wind = phase
		_loop(ambience, "sounds/ambience/%s_ambience.mp3" % phase)
		if _fade:
			_fade.kill()
		ambience.volume_db = -34.0
		_fade = create_tween()
		_fade.tween_property(ambience, "volume_db", -14.0, 0.8)
	if raining and not rain.playing:
		_loop(rain, "sounds/ambience/rain_ambience.mp3")
	elif not raining and rain.playing:
		rain.stop()


func update_actor(action: String, sprinting: bool) -> void:
	var key := "run" if sprinting else action
	if _actor_action == key:
		return
	_actor_action = key
	if voice.playing or not ACTION_SOUNDS.has(key):
		return
	var clip := stream_for("sounds/the_man/" + ACTION_SOUNDS[key])
	if clip:
		_actor.stream = clip
		_actor.play()
