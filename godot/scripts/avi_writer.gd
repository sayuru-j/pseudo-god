extends RefCounted

# AVI 1.0 with indexed Motion JPEG frames and optional stereo 16-bit PCM.
# The recorder starts another file before approaching the RIFF size limit.
var file: FileAccess
var frames := 0
var audio_samples := 0
var _index: Array[PackedInt32Array] = []
var _movi := 0
var _frame_count := 0
var _video_length := 0
var _audio_length := 0


func open(path: String, width: int, height: int, fps: int, sample_rate := 0) -> bool:
	file = FileAccess.open(path, FileAccess.WRITE)
	if file == null:
		return false
	_fourcc("RIFF")
	file.store_32(0)
	_fourcc("AVI ")
	var headers := _begin_list("hdrl")
	_fourcc("avih")
	file.store_32(56)
	file.store_32(roundi(1000000.0 / fps))
	file.store_32(width * height * 3 * fps)
	file.store_32(0)
	file.store_32(0x110)
	_frame_count = file.get_position()
	file.store_32(0)
	file.store_32(0)
	file.store_32(2 if sample_rate > 0 else 1)
	file.store_32(width * height * 3)
	file.store_32(width)
	file.store_32(height)
	for i in range(4): file.store_32(0)
	var video := _begin_list("strl")
	_video_length = _stream_header("vids", "MJPG", 1, fps, width * height * 3, 0, width, height)
	_fourcc("strf")
	file.store_32(40)
	file.store_32(40)
	file.store_32(width)
	file.store_32(height)
	file.store_16(1)
	file.store_16(24)
	_fourcc("MJPG")
	file.store_32(width * height * 3)
	for i in range(4): file.store_32(0)
	_end_list(video)
	if sample_rate > 0:
		var audio := _begin_list("strl")
		_audio_length = _stream_header("auds", "", 4, sample_rate * 4, 0, 4, 0, 0)
		_fourcc("strf")
		file.store_32(16)
		file.store_16(1)
		file.store_16(2)
		file.store_32(sample_rate)
		file.store_32(sample_rate * 4)
		file.store_16(4)
		file.store_16(16)
		_end_list(audio)
	_end_list(headers)
	_movi = _begin_list("movi")
	return true


func _stream_header(type: String, handler: String, scale_value: int, rate: int, buffer: int, sample_size: int, width: int, height: int) -> int:
	_fourcc("strh")
	file.store_32(56)
	_fourcc(type)
	if type == "auds": file.store_32(0)
	else: _fourcc(handler)
	file.store_32(0)
	file.store_16(0)
	file.store_16(0)
	file.store_32(0)
	file.store_32(scale_value)
	file.store_32(rate)
	file.store_32(0)
	var length := file.get_position()
	file.store_32(0)
	file.store_32(buffer)
	file.store_32(0xffffffff)
	file.store_32(sample_size)
	file.store_16(0)
	file.store_16(0)
	file.store_16(width)
	file.store_16(height)
	return length


func add_frame(jpeg: PackedByteArray, pcm: PackedByteArray) -> bool:
	if file == null:
		return false
	_chunk("00dc", jpeg, true)
	frames += 1
	if not pcm.is_empty() and _audio_length > 0:
		_chunk("01wb", pcm, false)
		audio_samples += pcm.size() >> 2
	return file.get_error() == OK


func position() -> int:
	return file.get_position() if file else 0


func finish() -> void:
	if file == null:
		return
	_end_list(_movi)
	_fourcc("idx1")
	file.store_32(_index.size() * 16)
	for chunk in _index:
		_fourcc("00dc" if chunk[0] else "01wb")
		file.store_32(16 if chunk[0] else 0)
		file.store_32(chunk[1])
		file.store_32(chunk[2])
	_patch(4, file.get_position() - 8)
	_patch(_frame_count, frames)
	_patch(_video_length, frames)
	if _audio_length > 0:
		_patch(_audio_length, audio_samples)
	file.close()
	file = null


func _fourcc(value: String) -> void:
	file.store_buffer(value.to_ascii_buffer())


func _begin_list(type: String) -> int:
	_fourcc("LIST")
	var length := file.get_position()
	file.store_32(0)
	_fourcc(type)
	return length


func _end_list(offset: int) -> void:
	_patch(offset, file.get_position() - offset - 4)


func _patch(offset: int, value: int) -> void:
	var tail := file.get_position()
	file.seek(offset)
	file.store_32(value)
	file.seek(tail)


func _chunk(type: String, bytes: PackedByteArray, video: bool) -> void:
	_index.append(PackedInt32Array([1 if video else 0, file.get_position() - _movi - 4, bytes.size()]))
	_fourcc(type)
	file.store_32(bytes.size())
	file.store_buffer(bytes)
	if bytes.size() & 1:
		file.store_8(0)
