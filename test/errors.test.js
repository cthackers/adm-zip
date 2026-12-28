"use strict";

const { expect } = require("chai");
const Zip = require("../adm-zip");
const Errors = require("../util/errors");
const { STORED, DEFLATED, craftZip } = require("./helpers");

// The first use of an error message filled in its template for good, so every later
// error of that type showed the file name of the first one, possibly another user's.

describe("error messages", () => {
    it("show the argument of the current call", () => {
        for (const name of ["first.txt", "second.txt", "$&.txt"]) {
            expect(Errors.FILE_NOT_FOUND(name).message).to.equal(`ADM-ZIP: File not found: "${name}"`);
            expect(Errors.DUPLICATE_ENTRY(name).message).to.equal(`ADM-ZIP: Duplicate entry name ${name}`);
        }
    });

    it("are errors with a fixed text when there is no argument", () => {
        expect(Errors.NO_ZIP()).to.be.an("error").with.property("message", "ADM-ZIP: No zip file was loaded");
    });

    // only one of the four ways to read a file named it, the others showed "{0}"
    for (const [type, method] of Object.entries({ stored: STORED, compressed: DEFLATED })) {
        it(`name the damaged file, ${type}`, async () => {
            const open = () => new Zip(craftZip([{ name: "folder/a.txt", content: "content", method, crc: 1 }]));
            const message = 'ADM-ZIP: CRC32 checksum failed "folder/a.txt"';

            expect(() => open().readFile("folder/a.txt"))
                .to.throw(Error)
                .with.property("message", message);
            const err = await new Promise((resolve) => open().readFileAsync("folder/a.txt", (data, err) => resolve(err)));
            expect(err).to.be.an("error").with.property("message", message);
        });
    }
});
