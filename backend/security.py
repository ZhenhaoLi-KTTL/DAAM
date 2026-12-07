"""Shared validation for DAAM's authenticated local transports."""

import re
from hmac import compare_digest

from starlette.datastructures import Headers

from backend.config import LOOPBACK, TOKEN_PATTERN

TOKEN_HEADER = "X-DAAM-Token"
HOST_PATTERN = re.compile(re.escape(LOOPBACK) + r"(?::[0-9]{1,5})?")


def host_allowed(headers: Headers) -> bool:
    hosts = headers.getlist("host")
    return len(hosts) == 1 and HOST_PATTERN.fullmatch(hosts[0]) is not None


def valid_token(value: str, expected: str) -> bool:
    return re.fullmatch(TOKEN_PATTERN, value) is not None and compare_digest(value, expected)
