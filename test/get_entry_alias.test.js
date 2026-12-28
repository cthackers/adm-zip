"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const { STORED, craftZip } = require("./helpers");

// addFile() stores the cleaned-up name, and archives from other tools may
// contain names like "./a.txt". Either way the entry must be findable by the
// name it is extracted to, not only by one exact spelling.
describe("getEntry with aliased names", () => {
    it("finds entries added under a name that addFile cleans up", () => {
        const zip = new Zip();
        zip.addFile("/a.txt", Buffer.from("1"));
        zip.addFile("dir\\b.txt", Buffer.from("2"));

        expect(zip.getEntry("/a.txt").getData().toString()).to.equal("1");
        expect(zip.getEntry("a.txt").getData().toString()).to.equal("1");
        expect(zip.getEntry("dir\\b.txt").getData().toString()).to.equal("2");
        expect(zip.getEntry("dir/b.txt").getData().toString()).to.equal("2");
    });

    for (const name of ["./a.txt", "/a.txt", "a//b.txt", "dir\\b.txt"]) {
        it(`finds an archive entry stored as ${JSON.stringify(name)}`, () => {
            const zip = new Zip(craftZip([{ name, content: "x", method: STORED }]));
            const clean = name
                .replace(/^[./\\]+/, "")
                .replace(/\\/g, "/")
                .replace("//", "/");
            expect(zip.getEntry(name).getData().toString()).to.equal("x");
            expect(zip.getEntry(clean).getData().toString()).to.equal("x");
        });
    }
});
