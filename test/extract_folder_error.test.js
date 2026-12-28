"use strict";

const { expect } = require("chai");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Zip = require("../adm-zip");
const { STORED, craftZip, collectCalls } = require("./helpers");

// extractAllToAsync reported a folder it could not create and then carried on, so the
// callback was called again: once per failed folder and finally without an error.

describe("extractAllToAsync when a folder cannot be created", () => {
    let target;

    beforeEach(() => {
        target = fs.mkdtempSync(path.join(os.tmpdir(), "adm-zip-folder-error-"));
        fs.writeFileSync(path.join(target, "one"), "a file in the way");
        fs.writeFileSync(path.join(target, "two"), "a file in the way");
    });

    afterEach(() => fs.rmSync(target, { recursive: true, force: true }));

    const open = () => new Zip(craftZip(["one/", "two/", "a.txt"].map((name) => ({ name, content: "", method: STORED }))));

    it("calls back once, with the error, and extracts nothing", async () => {
        const calls = await collectCalls((cb) => open().extractAllToAsync(target, true, false, cb));
        expect(calls).to.have.lengthOf(1);
        expect(calls[0][0])
            .to.be.an("error")
            .with.property("message")
            .that.matches(/Unable to create folder.*one/);
        expect(fs.readdirSync(target).sort()).to.eql(["one", "two"]);
    });

    it("rejects the promise and extracts nothing", async () => {
        const err = await open()
            .extractAllToAsync(target, true)
            .then(
                () => null,
                (e) => e
            );
        expect(err)
            .to.be.an("error")
            .with.property("message")
            .that.matches(/Unable to create folder/);
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(fs.readdirSync(target).sort()).to.eql(["one", "two"]);
    });
});
