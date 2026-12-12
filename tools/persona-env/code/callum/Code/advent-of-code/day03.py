# Day 3 part 1: the memory is scrambled. Only exact mul(a,b) calls count,
# with a and b of 1 to 3 digits. Add up every product.
# Part 2 adds do() and don't(), not done yet.

import re
import sys

MUL = re.compile(r"mul\((\d{1,3}),(\d{1,3})\)")


def part1(text):
    return sum(int(a) * int(b) for a, b in MUL.findall(text))


if __name__ == "__main__":
    path = sys.argv[1] if len(sys.argv) > 1 else "input.txt"
    print("part 1:", part1(open(path).read()))
    assert part1("xmul(2,4)!mul(5,5)mul[3,7]") == 33  # my own quick check
