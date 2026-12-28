"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, craftZip } = require("./helpers");

// extractEntryTo read the permissions from its argument instead of the entry in the
// archive. That failed when the entry was given by name, and let an entry-like object
// set any mode, including setuid.

const isWin = process.platform === "win32";

describe("extractEntryTo with keepOriginalPermission", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-entry-permissions-"));
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    const cases = {
        "an entry name": () => "run.sh",
        "an entry": (zip) => zip.getEntry("run.sh"),
        "an entry-like object with other permissions": () => ({ entryName: "run.sh", header: { fileAttr: 0o4777 } })
    };

    for (const [title, argument] of Object.entries(cases)) {
        it(`uses the archived permissions when given ${title}`, () => {
            const zip = new Zip(craftZip([{ name: "run.sh", content: "data", method: STORED, mode: 0o100750 }]));
            const file = path.join(target, "run.sh");
            expect(zip.extractEntryTo(argument(zip), target, true, true, true)).to.equal(true);
            expect(fs.readFileSync(file, "utf8")).to.equal("data");
            if (!isWin) expect((fs.statSync(file).mode & 0o7777).toString(8)).to.equal("750");
        });
    }
});
