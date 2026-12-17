extends RefCounted

const AviWriter = preload("res://scripts/avi_writer.gd")

var _failed := false


func run(game: Node) -> void:
	# Allow the audio server to mix between scene transitions in this synchronous test.
	var start: Dictionary = game.call_sim("start", {"mode": "adventure", "seed": 69})
	_check(start.has("grid") and not start.has("error"), "Load seeded Adventure: %s" % start.get("error", ""))
	if _failed:
		game.get_tree().quit(1)
		return
	var tile := Vector2i(int(start.state.tileX) + 2, int(start.state.tileY))
	var queued: Dictionary = game.call_sim("ping", {"x": tile.x, "y": tile.y})
	var spring: Dictionary = game.call_sim("step", {"count": 1})
	_check(queued.get("ok", false) and spring.events.any(func(event: Dictionary): return event.kind == "godPing"), "Apply god power on the next tick")
	var first: Dictionary = game.call_sim("step", {"count": 179})
	_check(first.get("stepped", 0) == 179 and absf(float(first.state.hours) - 13.0) < 0.0001, "Advance deterministic survival simulation")
	var save: Dictionary = game.call_sim("save")
	game.call_sim("start", {"mode": "adventure", "save": JSON.stringify(save.save)})
	var restored: Dictionary = game.call_sim("snapshot")
	_check(restored.state.clock == first.state.clock and restored.state.x == first.state.x, "Restore Adventure save")
	_check(game.start_session({"mode": "manual"}), "Enter Manual Play through the game scene")
	var x: float = game.state.x
	game.apply_reply(game.call_sim("manual", {"dt": 0.1, "x": -1.0, "y": 0.0, "sprint": true}))
	_check(game.state.x < x and game.state.sprint, "Manual movement and sprint")
	game.island.update_view(game.state, 0.016)
	_check(is_equal_approx(game.island.avatar.position.x, game.state.x + 0.5), "Synchronize sprint animation with world position")
	_check(game.island._hand != null, "Attach torch to the animated hand")
	game.hud.show_dock("weather")
	game.hud.show_dock("")
	var manual_start: float = game.state.hours
	game.interact("sleep")
	game.interact("skip")
	_check(game.state.action == "sleep" and float(game.state.hours) > manual_start, "Manual sleep and forward clock")
	game.interact("sleep")
	_check(game.state.action == "idle", "Manual wake")
	game.hud.show_dock("inventory")
	game.hud.update_state(game.state)
	_check(game.island.player.has_animation("wakeStand"), "Import character rig and story animation")
	await game.get_tree().create_timer(0.1).timeout
	game.open_story("episode-1", false)
	_check(game.mode == "story" and game.state.action == "sleep", "Open Episode 1")
	var opening: Dictionary = game.call_sim("step", {"count": 8})
	_check(opening.get("stepped", 0) == 1 and opening.events.any(func(event: Dictionary): return event.kind == "say"), "Pause timed stepping for authored dialogue")
	await game.get_tree().create_timer(0.1).timeout
	game.editor.open_blank(16)
	_check(game.mode == "editor" and int(game.editor.map.size) == 16, "Open native Map Editor")
	var painted: Dictionary = game.call_sim("editor.paint", {"x": 8, "y": 8, "tool": "brush", "tile": "grass", "brush": 3, "begin": true})
	_check(painted.get("changed", false), "Paint authored terrain")
	var validated: Dictionary = game.call_sim("editor.validate", {"startAt": "Day 1 11:00", "timeline": [{"tick": 1, "type": "say", "text": "Test"}]})
	_check(validated.has("map") and validated.map.tiles[8][8] == "grass", "Validate map and timeline files")
	var undone: Dictionary = game.call_sim("editor.undo")
	_check(undone.map.tiles[8][8] == "sea" and undone.redo, "Undo map stroke")
	var image := Image.create_empty(32, 32, false, Image.FORMAT_RGB8)
	image.fill(Color("759b43"))
	var writer := AviWriter.new()
	var path := "user://smoke-clip-%d.avi" % Time.get_ticks_usec()
	var opened := writer.open(path, 32, 32, 24, 48000)
	_check(opened, "Open cinematic AVI")
	if opened:
		var pcm := PackedByteArray()
		pcm.resize(8000)
		_check(writer.add_frame(image.save_jpg_to_buffer(), pcm), "Write indexed video and audio")
		writer.finish()
		var file := FileAccess.open(path, FileAccess.READ)
		_check(file.get_buffer(4).get_string_from_ascii() == "RIFF", "Finalize cinematic container")
		file.close()
		DirAccess.remove_absolute(ProjectSettings.globalize_path(path))
	if not _failed:
		print("Godot smoke passed")
	await game.get_tree().create_timer(0.1).timeout
	game.set_process(false)
	for player in game.audio.get_children():
		if player is AudioStreamPlayer:
			player.stop()
	await game.get_tree().create_timer(0.15).timeout
	game.get_tree().quit(1 if _failed else 0)


func _check(condition: bool, label: String) -> void:
	if condition:
		print("PASS  %s" % label)
	else:
		_failed = true
		printerr("FAIL  %s" % label)
