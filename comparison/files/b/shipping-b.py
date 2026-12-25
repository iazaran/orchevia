"""Orders of 100 or more ship for free."""


def shipping(total):
    return 0 if total >= 100 else 7.5
