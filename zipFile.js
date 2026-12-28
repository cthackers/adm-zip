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
    var password = null;
    // Folders that have no entry of their own but contain entries. They are created on
    // demand: a deeply nested name has thousands of parents, so creating them all up
    // front lets a tiny archive exhaust CPU and memory.
    const implicitFolders = new Map();
    const deletedFolders = new Set();
    let loadedNames = []; // entry names as read from the archive
    let loadedNamesSorted = false;
    const unusualNames = new Map(); // files like "./a.txt", by the name they are extracted to

    // assign options
    const opts = options;

    const { noSort, decoder } = opts;

    if (inBuffer) {
        // is a memory buffer
        readMainHeader(opts.readEntries);
    } else {
        // none. is a new file
        loadedEntries = true;
    }

    // index of the first name inside the folder, the rest follow it
    function findInFolder(/*String*/ folder) {
        if (!loadedNamesSorted) {
            loadedNames.sort();
            loadedNamesSorted = true;
        }
        let low = 0;
        let high = loadedNames.length;
        while (low < high) {
            const mid = (low + high) >>> 1;
            if (loadedNames[mid] <= folder) low = mid + 1;
            else high = mid;
        }
        return low;
    }

    function getImplicitFolder(/*String*/ name) {
        if (typeof name !== "string" || !name.endsWith("/") || deletedFolders.has(name)) return null;

        let folder = implicitFolders.get(name);
        if (!folder) {
            const index = findInFolder(name);
            if (index === loadedNames.length || !loadedNames[index].startsWith(name)) return null;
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
        for (let i = findInFolder(parent); i < loadedNames.length && loadedNames[i].startsWith(parent); i++) {
            const name = loadedNames[i];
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

    function readEntries() {
        entryTable = Object.create(null);
        if (mainHeader.diskEntries > (inBuffer.length - mainHeader.offset) / Utils.Constants.CENHDR) {
            throw Utils.Errors.DISK_ENTRY_TOO_LARGE();
        }
        entryList = new Array(mainHeader.diskEntries); // total number of entries
        const files = new Set();
        unusualNames.clear();
        var index = mainHeader.offset; // offset of first CEN header
        for (var i = 0; i < entryList.length; i++) {
            var tmp = index,
                entry = new ZipEntry(opts, inBuffer);
            entry.header = inBuffer.slice(tmp, (tmp += Utils.Constants.CENHDR));

            entry.entryName = inBuffer.slice(tmp, (tmp += entry.header.fileNameLength));

            if (entry.header.extraLength) {
                entry.extra = inBuffer.slice(tmp, (tmp += entry.header.extraLength));
            }

            if (entry.header.commentLength) entry.comment = inBuffer.slice(tmp, tmp + entry.header.commentLength);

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
        implicitFolders.clear();
        deletedFolders.clear();
        loadedNames = Object.keys(entryTable);
        loadedNamesSorted = false;
        // only now: after an error the next access has to fail again instead of using
        // the entries that were read so far
        loadedEntries = true;
    }

    function readMainHeader(/*Boolean*/ readNow) {
        var i = inBuffer.length - Utils.Constants.ENDHDR, // END header size
            max = Math.max(0, i - 0xffff), // 0xFFFF is the max zip file comment length
            n = max,
            endStart = inBuffer.length,
            endOffset = -1, // Start offset of the END header
            commentEnd = 0;

        // option to search header form entire file
        const trailingSpace = typeof opts.trailingSpace === "boolean" ? opts.trailingSpace : false;
        if (trailingSpace) max = 0;

        for (i; i >= n; i--) {
            if (inBuffer[i] !== 0x50) continue; // quick check that the byte is 'P'
            if (inBuffer.readUInt32LE(i) === Utils.Constants.ENDSIG) {
                // "PK\005\006"
                endOffset = i;
                commentEnd = i;
                endStart = i + Utils.Constants.ENDHDR;
                // We already found a regular signature, let's look just a bit further to check if there's any zip64 signature
                n = i - Utils.Constants.END64HDR;
                continue;
            }

            if (inBuffer.readUInt32LE(i) === Utils.Constants.END64SIG) {
                // Found a zip64 signature, let's continue reading the whole zip64 record
                n = max;
                continue;
            }

            if (inBuffer.readUInt32LE(i) === Utils.Constants.ZIP64SIG) {
                // Found the zip64 record, let's determine it's size
                endOffset = i;
                endStart = i + Utils.readBigUInt64LE(inBuffer, i + Utils.Constants.ZIP64SIZE) + Utils.Constants.ZIP64LEAD;
                break;
            }
        }

        if (endOffset == -1) throw Utils.Errors.INVALID_FORMAT();

        mainHeader.loadFromBinary(inBuffer.slice(endOffset, endStart));
        if (mainHeader.commentLength) {
            _comment = inBuffer.slice(commentEnd + Utils.Constants.ENDHDR);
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
            _comment = Utils.toBuffer(val, decoder.encode);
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
         * @return ZipEntry
         */
        getEntry: function (/*String*/ entryName) {
            if (!loadedEntries) {
                readEntries();
            }
            return entryTable[entryName] || getImplicitFolder(entryName);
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
            entryList.push(entry);
            entryTable[entry.entryName] = entry;
            mainHeader.totalEntries = entryList.length;
        },

        /**
         * Removes the file with the given name from the entry list.
         *
         * If the entry is a directory, then all nested files and directories will be removed
         * @param entryName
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
            loadedNames = loadedNames.filter((name) => !name.startsWith(entryName));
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
            deletedFolders.add(entryName);
            const entry = entryTable[entryName];
            const index = entryList.indexOf(entry);
            if (index >= 0) {
                entryList.splice(index, 1);
                delete entryTable[entryName];
                mainHeader.totalEntries = entryList.length;
            }
        },

        /**
         *  Iterates and returns all nested files and directories of the given entry
         *
         * @param entry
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
                const compressedData = entry.getCompressedData();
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

            totalSize += mainHeader.mainHeaderSize; // also includes zip file comment length
            // point to end of data and beginning of central directory first record
            mainHeader.offset = dindex;
            mainHeader.totalEntries = totalEntries;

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
                    totalSize += mainHeader.mainHeaderSize; // also includes zip file comment length
                    // point to end of data and beginning of central directory first record
                    mainHeader.offset = dindex;
                    mainHeader.totalEntries = totalEntries;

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
