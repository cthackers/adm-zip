"use strict";

const { expect } = require("chai");
const Errors = require("../util/errors");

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
});
