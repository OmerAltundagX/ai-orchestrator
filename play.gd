extends SceneTree
## Plays a short, fixed list of steps in the running game and writes down what happened.
## Works for any project and needs nothing installed in it: the orchestrator starts Godot with
## this script and names the plan file in ORCHESTRATOR_PLAY. A step can only send input, wait,
## take a picture and read a property. It never calls a method or sets a value.

const FPS := 60
const SETTLE := 30   # frames between the start of the scene and the first step

var _plan: Dictionary
var _results: Array = []
var _notes := {}


func _initialize() -> void:
	var text := FileAccess.get_file_as_string(OS.get_environment("ORCHESTRATOR_PLAY"))
	_plan = JSON.parse_string(text)
	_play.call_deferred()


func _play() -> void:
	var scene: String = _plan.scene if _plan.scene else ProjectSettings.get_setting("application/run/main_scene", "")
	var error := change_scene_to_file(scene)
	if error != OK:
		_finish("The scene %s did not open: %s" % [scene, error_string(error)])
		return
	await _frames(SETTLE)
	for step: Dictionary in _plan.steps:
		_results.append(await _do(step))
		_write("")   # what is known so far survives a crash of the game
	_finish("")


func _do(step: Dictionary) -> Dictionary:
	match step.do:
		"press":
			for action: String in step.actions:
				if not InputMap.has_action(action):
					return {"error": "unknown input action " + action}
			for action: String in step.actions:
				_action(action, true)
			await _frames(_count(step.seconds))
			for action: String in step.actions:
				_action(action, false)
			await _frames(2)
			return {}
		"click":
			var place := root.get_final_transform() * Vector2(step.x, step.y)
			_mouse(place, null)
			await _frames(2)
			_mouse(place, true)
			await _frames(3)
			_mouse(place, false)
			await _frames(2)
			return {}
		"wait":
			await _frames(_count(step.seconds))
			return {}
		"shot":
			if DisplayServer.get_name() == "headless":
				return {"error": "no window to take a picture of"}
			await RenderingServer.frame_post_draw
			var saved := root.get_texture().get_image().save_png(step.path)
			return {} if saved == OK else {"error": error_string(saved)}
	return _look(step)


func _look(step: Dictionary) -> Dictionary:
	var node := _find(step.node)
	var test: String = step.get("test", "")
	if test == "exists" or test == "missing":
		return {"ok": (node != null) == (test == "exists")}
	if node == null:
		return {"ok": false, "error": "node not found"}
	if not String(step.property).get_slice(":", 0) in node:
		return {"ok": false, "error": "property not found"}
	var value: Variant = node.get_indexed(NodePath(step.property))
	var key := "%s|%s" % [step.node, step.property]
	var out := {"value": _plain(value)}
	if step.do == "note":
		_notes[key] = value
		return out
	if test in ["changed", "same", "increased", "decreased"]:
		if not _notes.has(key):
			return {"ok": false, "error": "no earlier note of this property"}
		out["was"] = _plain(_notes[key])
		out["ok"] = _compare(value, test, _notes[key])
	else:
		out["ok"] = _compare(value, test, step.value)
	return out


func _compare(value: Variant, test: String, other: Variant) -> bool:
	var numbers := typeof(value) in [TYPE_INT, TYPE_FLOAT] and typeof(other) in [TYPE_INT, TYPE_FLOAT]
	var equal: bool = str(value) == str(other)
	if numbers:
		equal = is_equal_approx(float(value), float(other))
	elif typeof(value) == typeof(other):
		equal = value == other
	match test:
		"==", "same": return equal
		"!=", "changed": return not equal
		">", "increased": return numbers and value > other and not equal
		"<", "decreased": return numbers and value < other and not equal
		">=": return numbers and (value > other or equal)
		"<=": return numbers and (value < other or equal)
	return false


## A node by absolute path (/root/World/Player), by group (group:player, the first one) or by name.
func _find(target: String) -> Node:
	if target.begins_with("/"):
		return root.get_node_or_null(target)
	if target.begins_with("group:"):
		return get_first_node_in_group(target.trim_prefix("group:"))
	return root.find_child(target, true, false)


func _plain(value: Variant) -> Variant:
	if value == null or typeof(value) in [TYPE_BOOL, TYPE_INT, TYPE_FLOAT]:
		return value
	return str(value).left(120)


## Sends the key the action is bound to, as a player would, so code that reads keys sees it too.
func _action(action: String, pressed: bool) -> void:
	for event: InputEvent in InputMap.action_get_events(action):
		if event is InputEventKey:
			var key: InputEventKey = event.duplicate()
			key.pressed = pressed
			Input.parse_input_event(key)
			return
	var plain := InputEventAction.new()
	plain.action = action
	plain.pressed = pressed
	plain.strength = 1.0 if pressed else 0.0
	Input.parse_input_event(plain)


func _mouse(place: Vector2, pressed: Variant) -> void:
	var event: InputEventMouse
	if pressed == null:
		event = InputEventMouseMotion.new()
	else:
		var button := InputEventMouseButton.new()
		button.button_index = MOUSE_BUTTON_LEFT
		button.pressed = pressed
		event = button
	event.position = place
	event.global_position = place
	Input.parse_input_event(event)


func _count(seconds: float) -> int:
	return maxi(1, roundi(seconds * FPS))


func _frames(count: int) -> void:
	for _i in count:
		await process_frame


func _write(error: String) -> void:
	var file := FileAccess.open(_plan.result, FileAccess.WRITE)
	file.store_string(JSON.stringify({"finished": _results.size() == _plan.steps.size(), "error": error, "results": _results}))


func _finish(error: String) -> void:
	_write(error)
	quit()
