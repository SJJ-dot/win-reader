import wreader_bridge


def log(arg):
    if isinstance(arg, str):
        wreader_bridge.log(arg)
    else:
        wreader_bridge.log(str(arg))
