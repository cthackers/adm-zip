"use strict";
const { expect } = require("chai");
const Errors = require("../util/errors");

describe("errors", () => {
    it("formats every call with its own arguments", () => {
        expect(Errors.FILE_NOT_FOUND("first.txt").message).to.equal('ADM-ZIP: File not found: "first.txt"');
        expect(Errors.FILE_NOT_FOUND("second.txt").message).to.equal('ADM-ZIP: File not found: "second.txt"');
        expect(Errors.FILE_IN_THE_WAY("C:\\a\\file.txt").message).to.equal("ADM-ZIP: There is a file in the way: C:\\a\\file.txt");
        expect(Errors.FILE_IN_THE_WAY("C:\\b\\other.txt").message).to.equal("ADM-ZIP: There is a file in the way: C:\\b\\other.txt");
    });

    it("keeps the template unchanged when called without arguments", () => {
        expect(Errors.DUPLICATE_ENTRY("one.txt").message).to.equal("ADM-ZIP: Duplicate entry name one.txt");
        expect(Errors.DUPLICATE_ENTRY().message).to.equal("ADM-ZIP: Duplicate entry name {0}");
        expect(Errors.DUPLICATE_ENTRY("two.txt").message).to.equal("ADM-ZIP: Duplicate entry name two.txt");
    });

    it("replaces a missing argument with an empty string", () => {
        expect(Errors.BAD_CRC().message).to.equal("ADM-ZIP: CRC32 checksum failed {0}");
        expect(Errors.BAD_CRC("deadbeef").message).to.equal("ADM-ZIP: CRC32 checksum failed deadbeef");
    });
});
