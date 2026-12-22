"""Windows taskbar identity for Arabella's standalone browser window."""
import ctypes as ct
from ctypes import wintypes
from pathlib import Path
import subprocess
import sys
import uuid


class PropertyKey(ct.Structure):
    _fields_ = [("format_id", ct.c_ubyte * 16), ("property_id", wintypes.DWORD)]

class StringPropertyVariant(ct.Structure):
    _fields_ = [
        ("variant_type", ct.c_ushort),
        ("reserved", ct.c_ushort * 3),
        ("value", ct.c_wchar_p),
        ("unused", ct.c_void_p),
    ]


def set_arabella_identity(hwnd, icon):
    directory = Path(__file__).resolve().parent
    command = subprocess.list2cmdline([sys.executable, str(directory / "Launch Arabella.pyw")])
    fmtid = (ct.c_ubyte * 16).from_buffer_copy(uuid.UUID("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3").bytes_le)
    iid = (ct.c_ubyte * 16).from_buffer_copy(uuid.UUID("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99").bytes_le)
    ole = ct.OleDLL("ole32")
    shell = ct.OleDLL("shell32")
    store = ct.c_void_p()
    ole.CoInitializeEx(None, 2)
    try:
        shell.SHGetPropertyStoreForWindow(wintypes.HWND(hwnd), ct.byref(iid), ct.byref(store))
        table = ct.cast(store, ct.POINTER(ct.POINTER(ct.c_void_p))).contents
        release = ct.WINFUNCTYPE(wintypes.ULONG, ct.c_void_p)(table[2])
        set_value = ct.WINFUNCTYPE(ct.HRESULT, ct.c_void_p, ct.c_void_p, ct.c_void_p)(table[6])
        try:
            # The shell reads the relaunch properties when the identity is assigned.
            for pid, value in ((2, command), (3, f"{icon},0"), (4, "Arabella"), (5, "TygerTheLyon.Arabella")):
                key = PropertyKey(fmtid, pid)
                variant = StringPropertyVariant(31, value=value)  # VT_LPWSTR
                status = set_value(store, ct.byref(key), ct.byref(variant))
                if status < 0:
                    raise OSError(f"Windows taskbar property {pid} failed: {status:#x}")
        finally:
            release(store)
    finally:
        ole.CoUninitialize()
