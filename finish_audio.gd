extends GutHookScript
## Let the audio mixer release playbacks before a headless test process exits.
## Works for any project: it stops every audio player still in the tree, and pauses the
## processing of autoloads that own one so they cannot restart playback. GUT's nodes are left alone.


func run() -> void:
	var tree := Engine.get_main_loop() as SceneTree
	for owner in tree.root.get_children():
		if _is_gut(owner):
			continue
		var players := owner.find_children("*", "", true, false).filter(_is_player)
		if _is_player(owner):
			players.append(owner)
		if players.is_empty():
			continue
		owner.set_process(false)
		for player: Node in players:
			player.stop()
			player.stream = null
	await tree.create_timer(0.25, true, false, true).timeout


func _is_player(node: Node) -> bool:
	return node is AudioStreamPlayer or node is AudioStreamPlayer2D or node is AudioStreamPlayer3D


func _is_gut(node: Node) -> bool:
	var script: Script = node.get_script()
	return script != null and script.resource_path.begins_with("res://addons/gut/")
