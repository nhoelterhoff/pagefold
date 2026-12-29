-- Rebuilds fixtures/positions.json from the real KOReader. Run it from KOReader's own folder:
--   cd koreader/lib/koreader && ./luajit /path/to/tests/make-positions.lua /path/to/tests/fixtures
-- It keeps the XPointer pairs in the file and asks KOReader's engine for the text between them.
require("setupkoenv")
local cre = require("libs/libkoreader-cre")
local dir = assert(arg[1], "fixtures folder missing")
cre.initCache(os.tmpname() .. ".cache", 0, true, 40)
cre.registerFont("./fonts/noto/NotoSerif-Regular.ttf")
local doc = cre.newDocView(600, 800, 1)
doc:setIntProperty("crengine.render.requested_dom_version", 20240114)
doc:setStringProperty("crengine.render.block.rendering.flags", "0x7FFFFFFF")
doc:setStyleSheet("./data/epub.css", "")
assert(doc:loadDocument(dir .. "/positions.epub"))
doc:renderDocument()

local rows = {}
for line in io.lines(dir .. "/positions.json") do
    local from, to = line:match('^%["(.-)", "(.-)", ')
    if from then
        assert(doc:isXPointerInDocument(from) and doc:isXPointerInDocument(to), from)
        local text = doc:getTextFromXPointers(from, to)
        text = text:gsub("\194\160", ""):gsub("\194\173", ""):gsub("%s+", ""):gsub('[\\"]', "\\%0")
        rows[#rows + 1] = string.format('["%s", "%s", "%s"]', from, to, text)
    end
end
local out = assert(io.open(dir .. "/positions.json", "w"))
out:write("[\n", table.concat(rows, ",\n"), "\n]\n")
out:close()
print(#rows .. " passages checked")
