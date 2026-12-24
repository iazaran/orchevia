"""Says what orders of 99, 100 and 101 pay: python3 try_orders.py shipping-a.py"""

import importlib.util
import sys

spec = importlib.util.spec_from_file_location("change", sys.argv[1])
change = importlib.util.module_from_spec(spec)
spec.loader.exec_module(change)

wrong = 0
for total in (99, 100, 101):
    free = change.shipping(total) == 0
    right = free == (total >= 100)
    wrong += not right
    print(f"{total}: {'free' if free else 'pays'}, {'right' if right else 'WRONG'}")
sys.exit(1 if wrong else 0)
