"""Errors the UI can explain without inventing a number."""


class UpstreamError(Exception):
    def __init__(self, code: str, message: str, status: int | None = None, retry_after: int | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.status = status
        self.retry_after = retry_after
