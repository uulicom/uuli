# Day 2: reports. Each line is a list of levels.
# Safe if the levels only go up or only go down, by 1 to 3 each step.
# Part 2: also safe if removing one level makes it safe.

import sys


def safe(levels):
    diffs = [b - a for a, b in zip(levels, levels[1:])]
    if all(1 <= d <= 3 for d in diffs):
        return True
    return all(-3 <= d <= -1 for d in diffs)


def safe_with_one_removed(levels):
    if safe(levels):
        return True
    # n is small (under 10), so just try every removal
    return any(safe(levels[:i] + levels[i + 1:]) for i in range(len(levels)))


def main():
    path = sys.argv[1] if len(sys.argv) > 1 else "input.txt"
    with open(path) as f:
        reports = [[int(x) for x in line.split()] for line in f if line.strip()]
    print("part 1:", sum(safe(r) for r in reports))
    print("part 2:", sum(safe_with_one_removed(r) for r in reports))


if __name__ == "__main__":
    main()
