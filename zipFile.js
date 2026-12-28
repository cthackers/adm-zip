const ZipEntry = require("./zipEntry");
const Headers = require("./headers");
const Utils = require("./util");

module.exports = function (/*Buffer|null*/ inBuffer, /** object */ options) {
    var entryList = [],
        // prototype-less: entry names come from untrusted input, so keys like
        // "__proto__" or "constructor" must be plain data, not touch the prototype
        // chain (which otherwise crashes addFile and hides such entries)
        entryTable = Object.create(null),
        _comment = Buffer.alloc(0),
        mainHeader = new Headers.MainHeader(),
        loadedEntries = false;
    // Folders that have no entry of their own but contain entries. They are created on
    // demand: a deeply nested name has thousands of parents, so creating them all up
    // front lets a tiny archive exhaust CPU and memory.
    const implicitFolders = new Map();
    const deletedFolders = new Set();
    let entryNames = []; // names of all entries, except the added ones
    let entryNamesSorted = false;
    let addedNames = []; // sorted into entryNames when they are needed
    const unusualNames = new Map(); // files like "./a.txt", by the name they are extracted to

    let directoryEnd = 0; // where the central directory has to end
    let ambiguous = false; // there are several END headers to choose from
    let isUntrusted = Boolean(inBuffer); // the loaded archive, not one that was saved here

    // assign options
    const opts = options;

    const { noSort, decoder, maxSize } = opts;

    if (inBuffer) {
        // is a memory buffer
        readMainHeader(opts.readEntries);
    } else {
        // none. is a new file
        loadedEntries = true;
    }

    // index of the first entry name after the given one
    function findNameAfter(/*String*/ name) {
        let low = 0;
        let high = entryNames.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (entryNames[mid] <= name) low = mid + 1;
            else high = mid;
        }
        return low;
    }

    function sortNames() {
        if (addedNames.length > 100) {
            entryNames = entryNames.concat(addedNames);
            entryNamesSorted = false;
            addedNames = [];
        }
        if (!entryNamesSorted) {
            entryNames.sort();
            entryNamesSorted = true;
        }
        // sorting again for a few names is slow when files are added one by one
        for (const name of addedNames) entryNames.splice(findNameAfter(name), 0, name);
        addedNames = [];
    }

    // index of the first name inside the folder, the rest follow it
    function findInFolder(/*String*/ folder) {
        sortNames();
        return findNameAfter(folder);
    }

    function getImplicitFolder(/*String*/ name) {
        if (typeof name !== "string" || !name.endsWith("/") || deletedFolders.has(name)) return null;

        const index = findInFolder(name);
        if (index === entryNames.length || !entryNames[index].startsWith(name)) return null;
        let folder = implicitFolders.get(name);
        if (!folder) {
            folder = new ZipEntry(opts);
            folder.entryName = name;
            folder.attr = 0x10;
            folder.temporary = true;
            implicitFolders.set(name, folder);
        }
        return folder;
    }

    function countImplicitFolders(/*String*/ parent) {
        let count = 0;
        let previous = parent;
        for (let i = findInFolder(parent); i < entryNames.length && entryNames[i].startsWith(parent); i++) {
            const name = entryNames[i];
            // names are sorted, so only the part that differs from the previous name
            // can contain folders that were not counted yet
            let pos = 0;
            while (pos < previous.length && name[pos] === previous[pos]) pos++;
            while ((pos = name.indexOf("/", pos)) !== -1) {
                count++;
                pos++;
            }
            if (name.endsWith("/")) count--; // has an entry of its own
            previous = name;
        }
        return count;
    }

    function hasSignature(/*Number*/ position, /*Number*/ signature) {
        return position >= 0 && position + 4 <= inBuffer.length && inBuffer.readUInt32LE(position) === signature;
    }

    // Tools find the central directory by its offset or by its size (it ends at the END
    // header), and its last entry by the number of entries or by the size. An archive where
    // that makes a difference shows other entries to a virus scanner than it extracts.
    // Wrong values that leave only one way to read the archive are accepted.
    function hasAmbiguousStart() {
        const { diskEntries, totalEntries, size, offset } = mainHeader;
        if (ambiguous || diskEntries !== totalEntries) return true;
        if (diskEntries > 0 && size === 0) return true;
        const start = directoryEnd - size;
        const { CENSIG } = Utils.Constants;
        return start !== offset && hasSignature(start, CENSIG) && (diskEntries === 0 || hasSignature(offset, CENSIG));
    }

    function hasAmbiguousEnd(/*Number*/ end) {
        return end > directoryEnd || (end < directoryEnd && hasSignature(end, Utils.Constants.CENSIG));
    }

    // Data in front of the archive makes all positions in it too small. The size of the
    // central directory tells where it really starts. Only used when there is nothing at
    // the given offset, so an archive that is fine is never read in another way.
    function getLeadingBytes() {
        const { diskEntries, size, offset } = mainHeader;
        const { CENSIG } = Utils.Constants;
        const start = directoryEnd - size;
        if (diskEntries === 0 || start <= offset || hasSignature(offset, CENSIG) || !hasSignature(start, CENSIG)) return 0;
        return start - offset;
    }

    // Tools that do not correct the positions must not find other files
    function correctOffsets(/*Number*/ leadingBytes, /*Number*/ end) {
        const { LOCSIG } = Utils.Constants;
        if (end !== directoryEnd) throw Utils.Errors.AMBIGUOUS_DIRECTORY();
        for (const { header } of entryList) {
            if (hasSignature(header.offset, LOCSIG)) throw Utils.Errors.AMBIGUOUS_DIRECTORY();
            if (!hasSignature(header.offset + leadingBytes, LOCSIG)) throw Utils.Errors.INVALID_CEN();
            header.offset += leadingBytes;
        }
    }

    // Entries that share their data unpack to far more than a compressed file of that size
    // could contain. The central directory is not available for data either.
    function rejectOverlaps(/*Number*/ directoryStart, /*Number*/ directoryStop) {
        const { LOCSIG, LOCHDR, LOCNAM, LOCEXT } = Utils.Constants;
        const ranges = [{ start: directoryStart, stop: directoryStop, entry: null }];
        for (const entry of entryList) {
            const start = entry.header.offset;
            // reading such an entry fails, the others are still usable
            if (start + LOCHDR > inBuffer.length || !hasSignature(start, LOCSIG)) continue;
            const nameAndExtra = inBuffer.readUInt16LE(start + LOCNAM) + inBuffer.readUInt16LE(start + LOCEXT);
            ranges.push({ start, stop: start + LOCHDR + nameAndExtra + entry.header.compressedSize, entry });
        }
        ranges.sort((a, b) => a.start - b.start);
        for (let i = 1; i < ranges.length; i++) {
            if (ranges[i].start < ranges[i - 1].stop) {
                const entry = ranges[i].entry || ranges[i - 1].entry;
                throw Utils.Errors.OVERLAPPING_ENTRIES(`"${entry.entryName}"`);
            }
        }
    }

    function readEntries() {
        entryTable = Object.create(null);
        if (mainHeader.diskEntries > (inBuffer.length - mainHeader.offset) / Utils.Constants.CENHDR) {
            throw Utils.Errors.DISK_ENTRY_TOO_LARGE();
        }
        if (hasAmbiguousStart()) throw Utils.Errors.AMBIGUOUS_DIRECTORY();
        entryList = new Array(mainHeader.diskEntries); // total number of entries
        const files = new Set();
        let unpackedSize = 0;
        unusualNames.clear();
        const leadingBytes = getLeadingBytes();
        const directoryStart = mainHeader.offset + leadingBytes;
        var index = directoryStart; // offset of first CEN header
        for (var i = 0; i < entryList.length; i++) {
            var tmp = index,
                entry = new ZipEntry(opts, inBuffer);
            entry.header = inBuffer.slice(tmp, (tmp += Utils.Constants.CENHDR));

            entry.entryName = inBuffer.slice(tmp, (tmp += entry.header.fileNameLength));

            if (entry.header.extraLength) {
                entry.extra = inBuffer.slice(tmp, (tmp += entry.header.extraLength));
            }

            if (entry.header.commentLength) entry.comment = inBuffer.slice(tmp, tmp + entry.header.commentLength);

            if (isUntrusted) {
                // Unpacking stops at the declared size. Stored entries are copied as they
                // are, whatever size they declare.
                const { size, compressedSize, method } = entry.header;
                unpackedSize += method === Utils.Constants.STORED ? Math.max(size, compressedSize) : size;
                if (unpackedSize > maxSize) throw Utils.Errors.MAX_SIZE_EXCEEDED(String(maxSize));
            }

            index += entry.header.centralHeaderSize;

            // Reject archives with two entries for the same file. getEntry() finds
            // entries by name while extractAllTo() writes all of them, so an app that
            // validates an entry before extracting could approve one content while a
            // different one lands on disk (GHSA-p634-w6r4-rjp2). Compare the names the
            // way extraction resolves them, "./a" and "x/../a" are both written to "a".
            const name = entry.entryName;
            const resolved = entry.isDirectory ? name : Utils.zipnamefix(name);
            if (name in entryTable || files.has(resolved)) {
                throw Utils.Errors.DUPLICATE_ENTRY(`"${name}"`);
            }
            if (!entry.isDirectory) {
                files.add(resolved);
                if (resolved !== name) unusualNames.set(resolved, name);
            }

            entryList[i] = entry;
            entryTable[name] = entry;
        }
        if (hasAmbiguousEnd(index)) throw Utils.Errors.AMBIGUOUS_DIRECTORY();
        if (leadingBytes) correctOffsets(leadingBytes, index);
        if (isUntrusted) rejectOverlaps(directoryStart, index);
        isUntrusted = false;
        implicitFolders.clear();
        deletedFolders.clear();
        entryNames = Object.keys(entryTable);
        entryNamesSorted = false;
        addedNames = [];
        // only now: after an error the next access has to fail again instead of using
        // the entries that were read so far
        loadedEntries = true;
    }

    function readMainHeader(/*Boolean*/ readNow) {
        const { ENDHDR, ENDSIG, ENDCOM, ENDSUB, ENDTOT, ENDSIZ, ENDOFF, END64HDR, END64SIG, END64OFF, ZIP64HDR, ZIP64SIG, ZIP64SIZE, ZIP64LEAD } = Utils.Constants;

        // option to search header form entire file
        const trailingSpace = typeof opts.trailingSpace === "boolean" ? opts.trailingSpace : false;
        // 0xFFFF is the max zip file comment length
        const searchStart = trailingSpace ? 0 : Math.max(0, inBuffer.length - ENDHDR - 0xffff);
        const searched = inBuffer.slice(searchStart);
        const findBefore = (signature, /*Number*/ position) => {
            if (position < searchStart) return -1;
            const bytes = Buffer.alloc(4);
            bytes.writeUInt32LE(signature, 0);
            const index = searched.lastIndexOf(bytes, position - searchStart);
            return index === -1 ? -1 : searchStart + index;
        };

        // The last END header counts, "PK\005\006"
        const commentEnd = findBefore(ENDSIG, inBuffer.length - ENDHDR);
        if (commentEnd === -1) throw Utils.Errors.INVALID_FORMAT();
        let endOffset = commentEnd; // Start offset of the END header
        let endStart = commentEnd + ENDHDR;

        // Tools that expect the comment to reach the end of the file skip headers where it
        // does not, and use an earlier one instead
        const reachesEnd = (/*Number*/ position) => position + ENDHDR + inBuffer.readUInt16LE(position + ENDCOM) === inBuffer.length;
        if (!reachesEnd(commentEnd)) {
            let earlier = commentEnd;
            while (!ambiguous && (earlier = findBefore(ENDSIG, earlier - 1)) !== -1) ambiguous = reachesEnd(earlier);
        }

        const locator = commentEnd - END64HDR;
        if (hasSignature(locator, END64SIG)) {
            // Found a zip64 locator, the zip64 record is directly before it
            const position = Utils.readBigUInt64LE(inBuffer, locator + END64OFF);
            let record = findBefore(ZIP64SIG, locator - ZIP64HDR);
            if (position <= locator - ZIP64HDR && hasSignature(position, ZIP64SIG)) {
                if (record !== -1 && record !== position) ambiguous = true;
                record = position;
            }
            if (record !== -1) {
                // Found the zip64 record, let's determine it's size
                endOffset = record;
                endStart = record + Utils.readBigUInt64LE(inBuffer, record + ZIP64SIZE) + ZIP64LEAD;
            }
        }
        directoryEnd = endOffset;

        mainHeader.loadFromBinary(inBuffer.slice(endOffset, endStart));
        if (mainHeader.commentLength) {
            // there can be other data behind it, or it was cut off
            _comment = inBuffer.slice(commentEnd + ENDHDR, commentEnd + ENDHDR + mainHeader.commentLength);
            mainHeader.commentLength = _comment.length;
        }
        if (endOffset !== commentEnd) {
            // values that fit are in both headers and not every tool prefers the zip64 ones
            const differs = (/*Number*/ value, /*Number*/ limit, /*Number*/ value64) => value !== limit && value !== value64;
            const { EF_ZIP64_OR_16, EF_ZIP64_OR_32 } = Utils.Constants;
            if (
                differs(inBuffer.readUInt16LE(commentEnd + ENDSUB), EF_ZIP64_OR_16, mainHeader.diskEntries) ||
                differs(inBuffer.readUInt16LE(commentEnd + ENDTOT), EF_ZIP64_OR_16, mainHeader.totalEntries) ||
                differs(inBuffer.readUInt32LE(commentEnd + ENDSIZ), EF_ZIP64_OR_32, mainHeader.size) ||
                differs(inBuffer.readUInt32LE(commentEnd + ENDOFF), EF_ZIP64_OR_32, mainHeader.offset)
            ) {
                ambiguous = true;
            }
        }
        if (readNow) readEntries();
    }

    function sortEntries() {
        if (entryList.length > 1 && !noSort) {
            // Decode + lowercase each name once rather than on every comparison:
            // the entryName getter re-decodes the underlying buffer on each access,
            // so the previous inline comparator did O(n log n) redundant decoding.
            // Ordering is unchanged (same localeCompare on the same keys).
            entryList = entryList
                .map((entry) => ({ entry, key: entry.entryName.toLowerCase() }))
                .sort((a, b) => a.key.localeCompare(b.key))
                .map((pair) => pair.entry);
        }
    }

    return {
        /**
         * Returns an array of ZipEntry objects existent in the current opened archive
         * @return Array
         */
        get entries() {
            if (!loadedEntries) {
                readEntries();
            }
            return entryList.slice();
        },

        /**
         * Archive comment
         * @return {String}
         */
        get comment() {
            return decoder.decode(_comment);
        },
        set comment(val) {
            const comment = Utils.toBuffer(val, decoder.encode);
            if (comment.length > 0xffff) throw Utils.Errors.COMMENT_TOO_LONG();
            _comment = comment;
            mainHeader.commentLength = _comment.length;
        },

        getEntryCount: function () {
            if (!loadedEntries) {
                return mainHeader.diskEntries;
            }

            return entryList.length;
        },

        forEach: function (callback) {
            this.entries.forEach(callback);
        },

        /**
         * Returns a reference to the entry with the given name or null if entry is inexistent
         *
         * @param entryName
         * @param {boolean} [implicit] - also find folders that only exist in the names of other entries
         * @return ZipEntry
         */
        getEntry: function (/*String*/ entryName, implicit = true) {
            if (!loadedEntries) {
                readEntries();
            }
            if (entryTable[entryName]) return entryTable[entryName];
            // Entries may be stored under a name that resolves to another one
            // ("./a.txt", "dir\\b.txt"), and callers may ask by either spelling:
            // the one in the archive or the one it is extracted to.
            const resolved = Utils.zipnamefix(entryName);
            const alias = unusualNames.get(resolved) || unusualNames.get(entryName);
            if (alias && entryTable[alias]) return entryTable[alias];
            if (entryTable[resolved]) return entryTable[resolved];
            return implicit ? getImplicitFolder(entryName) || getImplicitFolder(resolved) : null;
        },

        /**
         * Adds the given entry to the entry list
         *
         * @param entry
         */
        setEntry: function (/*ZipEntry*/ entry) {
            if (!loadedEntries) {
                readEntries();
            }
            // replace an entry for the same file, the saved archive would be rejected
            if (unusualNames.has(entry.entryName)) this.deleteEntry(unusualNames.get(entry.entryName));
            const name = entry.entryName;
            addedNames.push(name);
            implicitFolders.delete(name);
            // deleted folders exist again when something is added to them
            for (let pos = name.indexOf("/"); pos !== -1 && deletedFolders.size > 0; pos = name.indexOf("/", pos + 1)) {
                deletedFolders.delete(name.slice(0, pos + 1));
            }
            entryList.push(entry);
            entryTable[name] = entry;
            mainHeader.totalEntries = entryList.length;
        },

        /**
         * Removes the file with the given name from the entry list.
         *
         * If the entry is a directory, then all nested files and directories will be removed
         * @param entryName
         * @param {boolean} [withsubfolders] - if false, the content of a directory is kept
         * @returns {void}
         */
        deleteFile: function (/*String*/ entryName, withsubfolders = true) {
            if (!loadedEntries) {
                readEntries();
            }
            const entry = this.getEntry(entryName);
            if (!entry) return;
            if (!entry.isDirectory || !withsubfolders) return this.deleteEntry(entryName);

            entryList = entryList.filter((child) => {
                const name = child.entryName;
                if (!name.startsWith(entryName)) return true;
                delete entryTable[name];
                return false;
            });
            sortNames();
            entryNames = entryNames.filter((name) => !name.startsWith(entryName));
            for (const name of implicitFolders.keys()) {
                if (name.startsWith(entryName)) implicitFolders.delete(name);
            }
            mainHeader.totalEntries = entryList.length;
        },

        /**
         * Removes the entry with the given name from the entry list.
         *
         * @param {string} entryName
         * @returns {void}
         */
        deleteEntry: function (/*String*/ entryName) {
            if (!loadedEntries) {
                readEntries();
            }
            if (entryName.endsWith("/")) deletedFolders.add(entryName);
            const entry = entryTable[entryName];
            const index = entryList.indexOf(entry);
            if (index >= 0) {
                entryList.splice(index, 1);
                delete entryTable[entryName];
                entryNames.splice(findInFolder(entryName) - 1, 1);
                mainHeader.totalEntries = entryList.length;
            }
        },

        /**
         *  Iterates and returns all nested files and directories of the given entry
         *
         * @param entry
         * @param {boolean} [subfolders] - if false, only the entry itself is returned
         * @return Array
         */
        getEntryChildren: function (/*ZipEntry*/ entry, subfolders = true) {
            if (!loadedEntries) {
                readEntries();
            }
            if (typeof entry === "object") {
                if (entry.isDirectory && subfolders) {
                    const list = [];
                    const name = entry.entryName;

                    for (const zipEntry of entryList) {
                        if (zipEntry.entryName.startsWith(name)) {
                            list.push(zipEntry);
                        }
                    }
                    return list;
                } else {
                    return [entry];
                }
            }
            return [];
        },

        /**
         *  How many child elements entry has
         *
         * @param {ZipEntry} entry
         * @return {integer}
         */
        getChildCount: function (entry) {
            if (entry && entry.isDirectory) {
                const list = this.getEntryChildren(entry);
                return (list.includes(entry) ? list.length - 1 : list.length) + countImplicitFolders(entry.entryName);
            }
            return 0;
        },

        /**
         * Returns the zip file
         *
         * @return Buffer
         */
        compressToBuffer: function () {
            if (!loadedEntries) {
                readEntries();
            }
            sortEntries();

            const dataBlock = [];
            const headerBlocks = [];
            let totalSize = 0;
            let dindex = 0;

            mainHeader.size = 0;
            mainHeader.offset = 0;
            let totalEntries = 0;

            for (const entry of this.entries) {
                // compress data and set local and entry header accordingly. Reason why is called first
                const compressedData = entry.encrypt(entry.getCompressedData());
                entry.header.offset = dindex;

                // 1. construct local header
                const localHeader = entry.packLocalHeader();
                const dataDescriptor = entry.header.dataDescriptorToBinary();

                // 2. offsets
                const dataLength = localHeader.length + compressedData.length + dataDescriptor.length;
                dindex += dataLength;

                // 3. store values in sequence
                dataBlock.push(localHeader);
                dataBlock.push(compressedData);
                dataBlock.push(dataDescriptor);

                // 4. construct central header
                const centralHeader = entry.packCentralHeader();
                headerBlocks.push(centralHeader);
                // 5. update main header
                mainHeader.size += centralHeader.length;
                totalSize += dataLength + centralHeader.length;
                totalEntries++;
            }

            // point to end of data and beginning of central directory first record
            mainHeader.offset = dindex;
            mainHeader.totalEntries = totalEntries;
            // also includes zip file comment length, known only now: zip64 needs more space
            totalSize += mainHeader.mainHeaderSize;

            dindex = 0;
            const outBuffer = Buffer.alloc(totalSize);
            // write data blocks
            for (const content of dataBlock) {
                content.copy(outBuffer, dindex);
                dindex += content.length;
            }

            // write central directory entries
            for (const content of headerBlocks) {
                content.copy(outBuffer, dindex);
                dindex += content.length;
            }

            // write main header
            const mh = mainHeader.toBinary();
            if (_comment) {
                _comment.copy(mh, mh.length - _comment.length); // add zip file comment
            }
            mh.copy(outBuffer, dindex);

            // Since we update entry and main header offsets,
            // they are no longer valid and we have to reset content
            // (Issue 64)

            inBuffer = outBuffer;
            directoryEnd = mainHeader.offset + mainHeader.size;
            loadedEntries = false;

            return outBuffer;
        },

        toAsyncBuffer: function (/*Function*/ onSuccess, /*Function*/ onFail, /*Function*/ onItemStart, /*Function*/ onItemEnd) {
            try {
                if (!loadedEntries) {
                    readEntries();
                }
                sortEntries();

                const dataBlock = [];
                const centralHeaders = [];
                let totalSize = 0;
                let dindex = 0;
                let totalEntries = 0;

                mainHeader.size = 0;
                mainHeader.offset = 0;

                const entries = this.entries;
                let index = 0;
                let entry = null;
                let name = "";
                let compressedData = null;

                const addEntry = function () {
                    if (onItemEnd) onItemEnd(name);
                    compressedData = entry.encrypt(compressedData);
                    entry.header.offset = dindex;

                    // 1. construct local header
                    const localHeader = entry.packLocalHeader();
                    const dataDescriptor = entry.header.dataDescriptorToBinary();

                    // 2. offsets
                    const dataLength = localHeader.length + compressedData.length + dataDescriptor.length;
                    dindex += dataLength;

                    // 3. store values in sequence
                    dataBlock.push(localHeader);
                    dataBlock.push(compressedData);
                    dataBlock.push(dataDescriptor);

                    // central header
                    const centalHeader = entry.packCentralHeader();
                    centralHeaders.push(centalHeader);
                    mainHeader.size += centalHeader.length;
                    totalSize += dataLength + centalHeader.length;
                    totalEntries++;
                };

                const finish = function () {
                    // point to end of data and beginning of central directory first record
                    mainHeader.offset = dindex;
                    mainHeader.totalEntries = totalEntries;
                    // also includes zip file comment length, known only now: zip64 needs more space
                    totalSize += mainHeader.mainHeaderSize;

                    dindex = 0;
                    const outBuffer = Buffer.alloc(totalSize);
                    dataBlock.forEach(function (content) {
                        content.copy(outBuffer, dindex); // write data blocks
                        dindex += content.length;
                    });
                    centralHeaders.forEach(function (content) {
                        content.copy(outBuffer, dindex); // write central directory entries
                        dindex += content.length;
                    });

                    const mh = mainHeader.toBinary();
                    if (_comment) {
                        _comment.copy(mh, mh.length - _comment.length); // add zip file comment
                    }

                    mh.copy(outBuffer, dindex); // write main header

                    // Since we update entry and main header offsets, they are no
                    // longer valid and we have to reset content using our new buffer
                    // (Issue 64)

                    inBuffer = outBuffer;
                    directoryEnd = mainHeader.offset + mainHeader.size;
                    loadedEntries = false;

                    onSuccess(outBuffer);
                };

                // Untouched entries call back synchronously: loop over those instead of
                // recursing, which overflows the stack on large archives.
                const processEntries = function () {
                    while (index < entries.length) {
                        entry = entries[index++];
                        name = entry.entryName + entry.extra.toString();
                        compressedData = null;
                        if (onItemStart) onItemStart(name);

                        let waiting = false;
                        entry.getCompressedDataAsync(function (data) {
                            compressedData = data;
                            if (!waiting) return;
                            // compressed on a later tick, where the outer try block is gone
                            try {
                                addEntry();
                                processEntries();
                            } catch (e) {
                                onFail(e);
                            }
                        });
                        if (!compressedData) {
                            waiting = true;
                            return;
                        }
                        addEntry();
                    }
                    finish();
                };

                processEntries();
            } catch (e) {
                onFail(e);
            }
        }
    };
};
