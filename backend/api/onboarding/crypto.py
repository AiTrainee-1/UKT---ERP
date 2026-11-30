"""Encryption of a candidate's sensitive numbers (Aadhaar, PAN, bank account) and of the stored portal address.

Fernet, with the key derived from settings.JWT_SECRET the way gate_credentials.py derives the gate-password key, under a
salt of its own (a gate password key never opens a candidate's Aadhaar, and the other way round). Rotating JWT_SECRET
makes the stored copies unreadable: decrypt() then answers None and the HR page shows the value as "not available".
Nothing here logs a value.
"""

from __future__ import annotations

import base64
import hashlib

from cryptography.fernet import Fernet, InvalidToken
from django.conf import settings

_SALT = "uktex-onboarding-pii:"


def _fernet() -> Fernet:
    digest = hashlib.sha256((_SALT + settings.JWT_SECRET).encode()).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def encrypt(value) -> str:
    """The Fernet copy of `value` ("" stays "")."""
    text = str(value or "").strip()
    return _fernet().encrypt(text.encode()).decode() if text else ""


def decrypt(ciphertext) -> str | None:
    """The plain value, "" for nothing stored, None when the copy cannot be read (the secret changed)."""
    if not ciphertext:
        return ""
    try:
        return _fernet().decrypt(str(ciphertext).encode()).decode()
    except (InvalidToken, ValueError, TypeError):
        return None


def mask(value) -> str:
    """ "XXXX XXXX 1234": everything but the last four characters hidden, in groups of four from the right."""
    text = "".join(ch for ch in str(value or "") if ch.isalnum())
    if not text:
        return ""
    hidden = "X" * max(0, len(text) - 4) + text[-4:]
    groups = []
    while hidden:
        groups.insert(0, hidden[-4:])
        hidden = hidden[:-4]
    return " ".join(groups)


def masked(ciphertext) -> str:
    plain = decrypt(ciphertext)
    if plain is None:
        return "Not available"
    return mask(plain)
