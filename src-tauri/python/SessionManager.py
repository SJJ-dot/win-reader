"""可见验证浏览器与 Cookie 桥，接口与 Android 端 SessionManager.py 保持一致。"""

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


def get_cookie(url):
    return _call(wreader_bridge.get_cookie, url)


def set_cookie(url, cookies):
    return _call(wreader_bridge.set_cookie, url, cookies)


def start_verification_activity(url, headers=None, html=None):
    """旧版书源接口：返回验证完成后的 Cookie 字符串。"""
    return _call(wreader_bridge.start_verification_activity, url, headers or {}, html or "")


def verification_activity_get(url, headers=None, html=None, encoding="utf-8", verificationKey=None):
    """新版书源接口：返回 {"url": ..., "html": ...} JSON 字符串。"""
    return _call(
        wreader_bridge.verification_activity_get,
        url,
        headers or {},
        html or "",
        encoding or "utf-8",
        verificationKey or "",
    )


def verification_activity_post(url, postData=None, verificationKey=None):
    return _call(
        wreader_bridge.verification_activity_post,
        url,
        postData or "",
        verificationKey or "",
    )
