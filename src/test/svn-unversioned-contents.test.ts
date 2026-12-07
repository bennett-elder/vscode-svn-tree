import assert from "node:assert/strict";
import * as nodePath from "node:path";
import test from "node:test";
import {
    createIgnoreMatcher,
    expandUnversionedFolders,
    SVN_DEFAULT_GLOBAL_IGNORES,
    type DirectoryEntry,
} from "../svn/svn-unversioned-contents";
import type { SvnStatusEntry } from "../svn/svn-types";
import { parseGlobalIgnoresXml } from "../svn/svn-xml-parser";

const ROOT = nodePath.resolve("/wc");

function toPosix(relativePath: string): string {
    return relativePath.replace(/\\/g, "/");
}

/** Fake disk: maps posix relative directory paths to their entries. */
function fakeDisk(tree: Record<string, string[]>) {
    const readDirectory = async (absolutePath: string): Promise<DirectoryEntry[]> => {
        const key = toPosix(nodePath.relative(ROOT, absolutePath));
        const names = tree[key];
        if (!names) {
            throw new Error(`ENOENT ${key}`);
        }
        return names.map((name) =>
            name.endsWith("/")
                ? { name: name.slice(0, -1), kind: "dir" as const }
                : { name, kind: "file" as const }
        );
    };
    return readDirectory;
}

function unversionedFolder(relativePath: string): SvnStatusEntry {
    return {
        absolutePath: nodePath.join(ROOT, relativePath),
        relativePath,
        kind: "dir",
        wcStatus: "unversioned",
    };
}

// Real output of `svn propget svn:global-ignores --show-inherited-props --xml src`
// (svn 1.15): src has its own value, and the root's value is inherited.
const REAL_INHERITED_XML = `<?xml version="1.0" encoding="UTF-8"?>
<properties>
<target
   path="C:\\wc">
<inherited_property
   name="svn:global-ignores">*.log
node_modules
</inherited_property>
</target>
<target
   path="C:/wc/src">
<property
   name="svn:global-ignores">*.tmp
</property>
</target>
</properties>`;

test("parseGlobalIgnoresXml collects own and inherited patterns, one per line", () => {
    assert.deepEqual(parseGlobalIgnoresXml(REAL_INHERITED_XML), ["*.log", "node_modules", "*.tmp"]);
});

test("parseGlobalIgnoresXml keeps a space-separated line as one pattern, like svn", () => {
    const xml = `<properties><target path="C:/wc"><inherited_property name="svn:global-ignores">*.log node_modules
</inherited_property></target></properties>`;
    assert.deepEqual(parseGlobalIgnoresXml(xml), ["*.log node_modules"]);
});

test("ignore patterns match names the way svn does", () => {
    const isIgnored = createIgnoreMatcher([...SVN_DEFAULT_GLOBAL_IGNORES, "*.log"]);

    // Built-in defaults.
    for (const name of ["a.o", "x.pyc", "__pycache__", ".DS_Store", "Thumbs.db", "thumbs.db", "lib.so.1", "f~", "#auto#", ".x.swp"]) {
        assert.equal(isIgnored(name), true, name);
    }
    // Case-sensitive, even on Windows (real svn add added UPPER.LOG despite *.log).
    assert.equal(isIgnored("a.log"), true);
    assert.equal(isIgnored("UPPER.LOG"), false);
    // Not ignored by default.
    for (const name of ["notes.txt", ".env", "x.bak", "node_modules", "lib.so.x"]) {
        assert.equal(isIgnored(name), false, name);
    }
    // One pattern with a space matches nothing ordinary.
    assert.equal(createIgnoreMatcher(["*.log node_modules"])("a.log"), false);
});

test("ignore pattern syntax: classes, negation, escapes, and a stray bracket", () => {
    assert.equal(createIgnoreMatcher(["[!a]*"])("b.txt"), true);
    assert.equal(createIgnoreMatcher(["[!a]*"])("a.txt"), false);
    assert.equal(createIgnoreMatcher(["[^a]*"])("a.txt"), false);
    assert.equal(createIgnoreMatcher(["\\*.txt"])("*.txt"), true);
    assert.equal(createIgnoreMatcher(["\\*.txt"])("a.txt"), false);
    assert.equal(createIgnoreMatcher(["a[b"])("a[b"), true);
    assert.equal(createIgnoreMatcher(["*.log"])("dir/a.log"), true, "names only; never paths in practice");
});

test("expandUnversionedFolders lists what svn add would add", async () => {
    // Mirrors a real svn 1.15 working copy with svn:global-ignores
    // "*.log\nnode_modules" on the root and svn's default global-ignores.
    const readDirectory = fakeDisk({
        scratch: ["notes.txt", "a.log", "UPPER.LOG", "b.tmp", "c.pyc", "x.bak", ".env", "__pycache__/", "node_modules/", "deep/"],
        "scratch/__pycache__": ["x.py"],
        "scratch/node_modules": ["pkg/"],
        "scratch/node_modules/pkg": ["index.js"],
        "scratch/deep": ["inner/"],
        "scratch/deep/inner": ["d.txt", "e.log"],
    });

    const result = await expandUnversionedFolders(ROOT, [unversionedFolder("scratch")], {
        readDirectory,
        ignorePatternsFor: async () => [...SVN_DEFAULT_GLOBAL_IGNORES, "*.log", "node_modules"],
    });
    const listed = result.map((entry) => toPosix(entry.relativePath)).sort();

    // Folders with listed contents (scratch, deep, deep/inner) have no row of their own.
    assert.deepEqual(listed, [
        "scratch/.env",
        "scratch/UPPER.LOG",
        "scratch/b.tmp",
        "scratch/deep/inner/d.txt",
        "scratch/notes.txt",
        "scratch/x.bak",
    ]);
    // The listed rows plus the folders they imply are exactly the set a real
    // `svn add scratch` added there.
    const implied = new Set(listed);
    for (const path of listed) {
        for (let parent = nodePath.posix.dirname(path); parent !== "."; parent = nodePath.posix.dirname(parent)) {
            implied.add(parent);
        }
    }
    assert.deepEqual([...implied].sort(), [
        "scratch",
        "scratch/.env",
        "scratch/UPPER.LOG",
        "scratch/b.tmp",
        "scratch/deep",
        "scratch/deep/inner",
        "scratch/deep/inner/d.txt",
        "scratch/notes.txt",
        "scratch/x.bak",
    ]);
    assert.ok(result.every((entry) => entry.wcStatus === "unversioned"));
    assert.ok(
        result.every((entry) => entry.unversionedRoot === nodePath.join(ROOT, "scratch")),
        "every listed row records its top-level unversioned folder"
    );
});

test("expandUnversionedFolders keeps rows for folders nothing else represents", async () => {
    const readDirectory = fakeDisk({
        empty: [],
        "only-ignored": ["a.pyc", "__pycache__/"],
        "only-ignored/__pycache__": ["x.py"],
        mixed: ["file.txt", "empty-sub/"],
        "mixed/empty-sub": [],
    });

    const result = await expandUnversionedFolders(
        ROOT,
        [unversionedFolder("empty"), unversionedFolder("only-ignored"), unversionedFolder("mixed")],
        { readDirectory, ignorePatternsFor: async () => [...SVN_DEFAULT_GLOBAL_IGNORES] }
    );

    assert.deepEqual(result.map((entry) => toPosix(entry.relativePath)).sort(), [
        "empty",
        "mixed/empty-sub",
        "mixed/file.txt",
        "only-ignored",
    ]);
    const byPath = (relativePath: string) =>
        result.find((entry) => toPosix(entry.relativePath) === relativePath);
    assert.equal(byPath("empty")?.unversionedRoot, undefined, "top-level folder rows are not nested rows");
    assert.equal(byPath("empty")?.unversionedFolderContents, "empty");
    assert.equal(byPath("only-ignored")?.unversionedFolderContents, "all-ignored");
    assert.equal(byPath("mixed/empty-sub")?.unversionedFolderContents, "empty");
    assert.equal(byPath("mixed/file.txt")?.unversionedFolderContents, undefined);
});

test("expandUnversionedFolders skips nested working copies entirely", async () => {
    const readDirectory = fakeDisk({
        scratch: ["notes.txt", "nested-wc/"],
        "scratch/nested-wc": [".svn/", "util.txt"],
    });

    const result = await expandUnversionedFolders(ROOT, [unversionedFolder("scratch")], {
        readDirectory,
        ignorePatternsFor: async () => [],
    });

    assert.deepEqual(result.map((entry) => toPosix(entry.relativePath)), ["scratch/notes.txt"]);
});

test("expandUnversionedFolders leaves a folder that is itself a working copy as one row", async () => {
    const readDirectory = fakeDisk({ checkout: [".svn/", "file.txt"] });

    const result = await expandUnversionedFolders(ROOT, [unversionedFolder("checkout")], {
        readDirectory,
        ignorePatternsFor: async () => [],
    });

    assert.equal(result.length, 1);
});

test("expandUnversionedFolders stops at the limit and keeps the folder row with a mark", async () => {
    const readDirectory = fakeDisk({
        big: ["a.txt", "b.txt", "c.txt", "d.txt"],
        later: ["e.txt"],
    });

    const result = await expandUnversionedFolders(
        ROOT,
        [unversionedFolder("big"), unversionedFolder("later")],
        { readDirectory, ignorePatternsFor: async () => [] },
        3
    );

    assert.deepEqual(
        result.slice(2).map((entry) => toPosix(entry.relativePath)),
        ["big/a.txt", "big/b.txt", "big/c.txt"]
    );
    assert.equal(result[0].unversionedContentsTruncated, true);
    assert.equal(result[1].unversionedContentsTruncated, true, "folders past the limit are marked too");
});

test("expandUnversionedFolders leaves other entries untouched", async () => {
    const changed: SvnStatusEntry = {
        absolutePath: nodePath.join(ROOT, "src/app.txt"),
        relativePath: "src/app.txt",
        kind: "file",
        wcStatus: "modified",
    };

    const result = await expandUnversionedFolders(ROOT, [changed], {
        readDirectory: async () => {
            throw new Error("must not read the disk");
        },
        ignorePatternsFor: async () => {
            throw new Error("must not look up ignores");
        },
    });

    assert.deepEqual(result, [changed]);
});
