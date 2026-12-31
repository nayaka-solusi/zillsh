"""Prints, for each of an instance's databases, the installed modules that the
repositories' new commits changed, as JSON: {"<database>": ["<module>", ...]}.

The argument is JSON:

    {"checkouts": "<folder of the checkouts, named by repository id>",
     "repositories": {"<id>": {"commit": "<new>", "current": "<checked out before>"}},
     "databases": ["<name>", ...],
     "marks": "<folder of the upgrade marks>"}

A database's mark (<marks>/<database>.json, {"<repository id>": "<commit>"}) holds
the commits it was last upgraded at. A repository's changes are those between that
commit (or, without a mark, the commit checked out before this run) and the new one,
as `git diff --name-only` lists them. A changed path counts for the module that holds
it: the first folder from the repository's root with a __manifest__.py, as Odoo and
find_modules.py see modules. A changed folder (a submodule moving to another commit)
counts for every module in it. A repository with no commit to compare with (newly
attached, or the old commit gone from a shallow checkout) counts every one of its
modules. A module that is not installed (state installed or to upgrade) is left out:
an update never installs one.

Run as the instance user, in its checkouts, with psql reaching its databases.
"""

import json
import os
import re
import subprocess
import sys

MODULE = re.compile(r"[A-Za-z0-9_]+")


def modules_under(root, folder):
    """The modules in folder (relative to root), the way find_modules.py finds them."""
    found = set()
    for path, subfolders, files in os.walk(os.path.join(root, folder)):
        if "__manifest__.py" in files:
            name = os.path.basename(path)
            if MODULE.fullmatch(name):
                found.add(name)
            subfolders.clear()
        else:
            subfolders[:] = [s for s in subfolders if not s.startswith(".")]
    return found


def module_of(root, path):
    """The modules a changed path counts for: the module holding it, or those in it."""
    parts = path.split("/")
    for depth in range(1, len(parts) + 1):
        folder = os.path.join(root, *parts[:depth])
        if os.path.isfile(os.path.join(folder, "__manifest__.py")):
            name = parts[depth - 1]
            return {name} if MODULE.fullmatch(name) else set()
    folder = os.path.join(root, path)
    return modules_under(root, path) if os.path.isdir(folder) and not os.path.islink(folder) else set()


def git(root, *args):
    return subprocess.run(["git", "-C", root, *args], capture_output=True, text=True)


def changed(root, commit, base, cache):
    key = (root, base)
    if key not in cache:
        if base == commit:
            cache[key] = set()
        elif not base or git(root, "cat-file", "-e", base + "^{commit}").returncode != 0:
            cache[key] = modules_under(root, "")
        else:
            diff = git(root, "diff", "--name-only", "--no-renames", "-z", base, commit)
            if diff.returncode != 0:
                sys.exit("git diff %s %s in %s: %s" % (base, commit, root, diff.stderr.strip()))
            cache[key] = set().union(*(module_of(root, p) for p in diff.stdout.split("\0") if p))
    return cache[key]


def installed(database, names):
    if not names:
        return []
    query = "SELECT name FROM ir_module_module WHERE state IN ('installed', 'to upgrade') AND name IN (%s) ORDER BY name" % (
        ", ".join("'%s'" % n for n in sorted(names))
    )
    result = subprocess.run(["psql", "--dbname=" + database, "-tAc", query], capture_output=True, text=True)
    if result.returncode != 0:
        sys.exit("psql %s: %s" % (database, result.stderr.strip()))
    return result.stdout.split()


spec = json.loads(sys.argv[1])
cache = {}
upgrades = {}
for database in spec["databases"]:
    try:
        with open(os.path.join(spec["marks"], database + ".json")) as f:
            mark = json.load(f)
    except (OSError, ValueError):
        mark = {}
    names = set()
    for repository_id, target in spec["repositories"].items():
        base = mark.get(repository_id) if isinstance(mark, dict) else None
        root = os.path.join(spec["checkouts"], repository_id)
        names |= changed(root, target["commit"], base if isinstance(base, str) else target["current"], cache)
    upgrades[database] = installed(database, names)
print(json.dumps(upgrades))
