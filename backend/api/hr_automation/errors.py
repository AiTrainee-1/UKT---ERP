"""The one refusal type of the engine: views answer it as {"error", "code", ...extra} with its status."""


class HrAutomationError(Exception):
    """A refused step: `message` for the person, `code` for the page, `status` for the response, `extra` for more keys."""

    def __init__(self, message: str, code: str = "invalid", status: int = 400, **extra):
        super().__init__(message)
        self.message, self.code, self.status, self.extra = message, code, status, extra
