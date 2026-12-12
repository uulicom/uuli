# Day 1: the dial. Each line turns it left or right, like L12 or R40.
# The dial reads 0 to 99 and starts at 50.
# Part 1: how many turns end on 0. Part 2: how many clicks pass through 0.

import sys

path = sys.argv[1] if len(sys.argv) > 1 else "input.txt"
turns = [(line[0], int(line[1:])) for line in open(path).read().split()]

pos = 50
ends_on_zero = 0
clicks_on_zero = 0

for direction, steps in turns:
    step = -1 if direction == "L" else 1
    # brute force is fine, the biggest turn is under 1000
    for _ in range(steps):
        pos = (pos + step) % 100
        if pos == 0:
            clicks_on_zero += 1
    if pos == 0:
        ends_on_zero += 1

print("part 1:", ends_on_zero)
print("part 2:", clicks_on_zero)
