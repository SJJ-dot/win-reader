"""隐藏 WebView2 请求桥，接口与 Android 端 WebViewClient.py 保持一致。"""

import wreader_bridge
from exec_script import ScriptAborted, check_aborted, is_cancelled_exception


def _call(fn, *args):
    check_aborted()
    try:
        return fn(*args)
    except ScriptAborted:
        raise
    except BaseException as e:
        if is_cancelled_exception(e):
            raise ScriptAborted("脚本任务已取消")
        raise


def web_get(url, headers=None, javaScript="document.documentElement.outerHTML", timeout=20000):
    if headers is None:
        headers = {}
    return _call(wreader_bridge.web_get, url, headers, javaScript, timeout)


def web_post(url, postData=None, javaScript="document.documentElement.outerHTML", timeout=20000, encoding="UTF-8"):
    if postData is None:
        postData = ""
    return _call(wreader_bridge.web_post, url, postData, javaScript, timeout, encoding)
