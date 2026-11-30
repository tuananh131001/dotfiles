--- === Translate ===
---
--- Translate the current selection between Japanese and English.
---
--- Providers are tried in the order of `Translate.providers`; when one is
--- unavailable (CLI missing, no API key) or fails, the next one is used:
---  * claude   - `claude -p --model haiku` (Claude Code CLI)
---  * opencode - DeepSeek V4 Flash on the OpenCode Go gateway
---  * gemini   - Google Gemini API
---
--- The translation is shown in a popup and copied to the clipboard.
---
--- Download: https://github.com/anhnt/spoon-translate

local obj = {}
obj.__index = obj

obj.name = "Translate"
obj.version = "2.0"
obj.author = "anh.nt <anh.nt@raksul.com>"
obj.homepage = "https://github.com/anhnt/spoon-translate"
obj.license = "MIT - https://opensource.org/licenses/MIT"

--- Translate.providers
--- Variable
--- Providers to try, in order. Any of "claudeDaemon" (always-on `claude -p`),
--- "claude" (a fresh `claude -p` per request), "opencode", "gemini".
obj.providers = { "claudeDaemon", "claude", "opencode", "gemini" }

--- Translate.claudeDaemon
--- Variable
--- Keep a `claude -p` process running in the background so translations skip
--- CLI start-up. It is a private child of Hammerspoon, reachable only through
--- its stdin/stdout pipes.
obj.claudeDaemon = true

--- Translate.claudeDaemonMaxJobs
--- Variable
--- Replace the daemon with a fresh one after this many jobs, so earlier texts
--- don't build up as conversation context.
obj.claudeDaemonMaxJobs = 10

--- Translate.claudeDaemonMaxChars
--- Variable
--- Also replace the daemon once its jobs add up to this many characters.
obj.claudeDaemonMaxChars = 20000

--- Translate.claudeDaemonTimeout
--- Variable
--- Seconds to wait for the daemon before falling back to the next provider.
obj.claudeDaemonTimeout = 20

--- Translate.claudePath
--- Variable
--- Path to the `claude` CLI. When nil, common install locations are searched.
obj.claudePath = nil

--- Translate.claudeModel
--- Variable
--- Model passed to `claude -p --model`.
obj.claudeModel = "haiku"

--- Translate.claudeThinking
--- Variable
--- Claude thinking: "off" disables it, otherwise the level passed to
--- `claude -p --effort` ("low", "medium", "high", "xhigh", "max").
obj.claudeThinking = "off"

--- Translate.geminiModel
--- Variable
--- Gemini model name.
obj.geminiModel = "gemini-flash-latest"

--- Translate.geminiApiKey
--- Variable
--- Gemini API key. When nil, the key is read from the macOS Keychain item
--- with service name `gemini`, then from the GEMINI_API_KEY environment variable.
obj.geminiApiKey = nil

--- Translate.baseUrl
--- Variable
--- Base URL of the OpenCode Go gateway.
obj.baseUrl = "https://opencode.ai/inference/go/v1"

--- Translate.apiKey
--- Variable
--- OpenCode Go API key. When nil, the key is read from the macOS Keychain item
--- with service name `opencode-go`.
obj.apiKey = nil

--- Translate.thinking
--- Variable
--- Reasoning effort sent to the model: "off", "low", "high" or "max".
obj.thinking = "off"

--- Translate.popupWidth
--- Variable
--- Width of the translation popup, in points.
obj.popupWidth = 380

--- Translate.popupHeight
--- Variable
--- Height of the translation popup, in points.
obj.popupHeight = 260

--- Translate.popupMargin
--- Variable
--- Gap between the popup and the top-right corner of the screen, in points.
obj.popupMargin = 16

--- Translate.timeout
--- Variable
--- Seconds to wait for a translation before giving up.
obj.timeout = 60

--- Translate.copyDelay
--- Variable
--- Seconds to wait for the frontmost app to answer Cmd+C.
obj.copyDelay = 0.12

--- Translate.maxSelectionLength
--- Variable
--- Refuse to translate a selection longer than this many characters.
obj.maxSelectionLength = 20000

local MODEL = "deepseek-v4.1-flash"
local CURL = "/usr/bin/curl"
local KEYCHAIN_SERVICE = "opencode-go"
local GEMINI_KEYCHAIN_SERVICE = "gemini"
local GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/models/"
local CLAUDE_CANDIDATES = {
  os.getenv("HOME") .. "/.local/bin/claude",
  os.getenv("HOME") .. "/.claude/local/claude",
  "/opt/homebrew/bin/claude",
  "/usr/local/bin/claude",
}
local SESSION_ID = hs.host.uuid()

local LANGUAGES = {
  ja2en = { from = "Japanese", to = "English", label = "JA → EN" },
  en2ja = { from = "English", to = "Japanese", label = "EN → JA" },
  auto2vi = { from = nil, to = "Vietnamese (Tiếng Việt)", label = "Auto → VI" },
}

local task = nil
local busy = false
local chooserModal = nil
local chooserAlert = nil
local chooserTimer = nil
local webview = nil
local closeHotkey = nil
local progress = nil

local function escapeHtml(s)
  return (s:gsub("&", "&amp;"):gsub("<", "&lt;"):gsub(">", "&gt;"))
end

local function trim(s)
  return (s:gsub("^%s+", ""):gsub("%s+$", ""))
end

local function closePopup()
  if closeHotkey then
    closeHotkey:delete()
    closeHotkey = nil
  end
  if webview then
    webview:delete()
    webview = nil
  end
end

local function showPopup(title, source, translation, elapsedText, modelLabel)
  closePopup()

  local screen = hs.screen.mainScreen():frame()
  local width = math.min(obj.popupWidth, screen.w - 2 * obj.popupMargin)
  local height = math.min(obj.popupHeight, screen.h - 2 * obj.popupMargin)
  local frame = {
    x = screen.x + screen.w - width - obj.popupMargin,
    y = screen.y + obj.popupMargin,
    w = width,
    h = height,
  }

  local html = string.format([[
<!DOCTYPE html>
<html><head><meta charset="utf-8"><style>
  :root { color-scheme: light dark; }
  body {
    margin: 0; padding: 12px 14px;
    font: 13px/1.5 -apple-system, "Hiragino Sans", sans-serif;
    background: #1e1e21; color: #f2f2f4;
  }
  h1 { margin: 0 0 8px; font-size: 10px; letter-spacing: .08em;
       text-transform: uppercase; color: #8d8d96; font-weight: 600; }
  .source { color: #9a9aa4; font-size: 11px; white-space: pre-wrap;
            word-wrap: break-word; max-height: 4.5em; overflow: hidden;
            padding-bottom: 8px; border-bottom: 1px solid #38383d;
            margin-bottom: 10px; }
  .result { white-space: pre-wrap; word-wrap: break-word; }
  footer { margin-top: 14px; font-size: 10px; color: #6f6f78; }
</style></head>
<body>
  <h1>%s</h1>
  <div class="source">%s</div>
  <div class="result">%s</div>
  <footer>%s · Copied to clipboard · %s · press Esc to close</footer>
</body></html>
]], escapeHtml(title), escapeHtml(source), escapeHtml(translation), escapeHtml(modelLabel), escapeHtml(elapsedText))

  webview = hs.webview.new(frame)
    :windowStyle({ "titled", "closable", "utility", "HUD" })
    :windowTitle("Translate")
    :shadow(true)
    :level(hs.drawing.windowLevels.modalPanel)
    :allowTextEntry(true)
    :html(html)
    :show()

  closeHotkey = hs.hotkey.bind({}, "escape", closePopup)
end

local function fail(message)
  if progress then
    hs.alert.closeSpecific(progress)
    progress = nil
  end
  hs.alert.show("Translate: " .. message, 3)
end

local function getSelection()
  local previousCount = hs.pasteboard.changeCount()
  hs.eventtap.keyStroke({ "cmd" }, "c", 0)

  local deadline = hs.timer.secondsSinceEpoch() + obj.copyDelay
  repeat
    if hs.pasteboard.changeCount() ~= previousCount then
      return hs.pasteboard.getContents()
    end
  until hs.timer.secondsSinceEpoch() > deadline

  return nil
end

local function keychainSecret(service)
  local output, ok = hs.execute("/usr/bin/security find-generic-password -s " .. service .. " -w 2>/dev/null")
  if not ok then return nil end
  local key = trim(output or "")
  if key == "" then return nil end
  return key
end

local function getApiKey()
  if obj.apiKey and obj.apiKey ~= "" then
    return obj.apiKey
  end
  return keychainSecret(KEYCHAIN_SERVICE)
end

local function getGeminiApiKey()
  if obj.geminiApiKey and obj.geminiApiKey ~= "" then
    return obj.geminiApiKey
  end
  local key = keychainSecret(GEMINI_KEYCHAIN_SERVICE)
  if key then return key end
  key = os.getenv("GEMINI_API_KEY")
  if key and key ~= "" then return key end
  return nil
end

local function findClaude()
  if obj.claudePath then
    return hs.fs.attributes(obj.claudePath) and obj.claudePath or nil
  end
  for _, path in ipairs(CLAUDE_CANDIDATES) do
    if hs.fs.attributes(path) then return path end
  end
  return nil
end

local function curlQuote(s)
  return '"' .. s:gsub("\\", "\\\\"):gsub('"', '\\"') .. '"'
end

local function describeError(status, body)
  local ok, decoded = pcall(hs.json.decode, body)
  local message = ok and type(decoded) == "table" and type(decoded.error) == "table" and decoded.error.message
  if type(message) ~= "string" or message == "" then
    message = trim(body)
  end
  if message == "" then
    return "HTTP " .. status
  end
  return "HTTP " .. status .. ": " .. message
end

-- Run curl with the request body (and the secret header) passed through a
-- config on stdin, so neither shows up in the process list. Calls
-- done(nil, body) on HTTP 200, or done(errorMessage) otherwise.
local function curlJson(url, secretHeader, extraHeaders, body, done)
  local config = "header = " .. curlQuote(secretHeader) .. "\n"
    .. "data-binary = " .. curlQuote(body) .. "\n"

  local args = {
    "-sS",
    "--max-time", tostring(obj.timeout),
    "-K", "-",
    "-w", "\n%{http_code}",
    "-H", "Content-Type: application/json",
    "-H", "User-Agent: Translate.spoon/" .. obj.version,
  }
  for _, h in ipairs(extraHeaders or {}) do
    table.insert(args, "-H")
    table.insert(args, h)
  end
  table.insert(args, url)

  task = hs.task.new(CURL, function(exitCode, stdout, stderr)
    task = nil
    if exitCode == 28 then
      return done("timed out after " .. obj.timeout .. "s")
    end
    if exitCode ~= 0 then
      local detail = trim(stderr or "")
      if detail == "" then detail = "curl exited with code " .. tostring(exitCode) end
      return done(detail)
    end
    local responseBody, status = (stdout or ""):match("^(.*)\n(%d+)$")
    if not status then
      return done("unreadable response")
    end
    if status ~= "200" then
      return done(describeError(status, responseBody))
    end
    done(nil, responseBody)
  end, args)

  task:setInput(config)
  if not task:start() then
    task = nil
    done("could not run " .. CURL)
  end
end

-- Each provider is function(systemPrompt, text, done), calling
-- done(err, result, modelLabel) when finished. Returning a string instead of
-- starting work means the provider is unavailable, for that reason.
local PROVIDERS = {}

local function claudeArgs(systemPrompt, extra)
  local args = {
    "-p",
    "--model", obj.claudeModel,
    "--system-prompt", systemPrompt,
    "--tools", "",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--no-session-persistence",
    "--setting-sources", "",
  }
  if obj.claudeThinking == "off" then
    table.insert(args, "--settings")
    table.insert(args, '{"alwaysThinkingEnabled":false}')
  elseif obj.claudeThinking then
    table.insert(args, "--effort")
    table.insert(args, obj.claudeThinking)
  end
  for _, a in ipairs(extra) do table.insert(args, a) end
  return args
end

local function claudeLabel()
  local label = "claude " .. obj.claudeModel
  if obj.claudeThinking then label = label .. " · " .. obj.claudeThinking .. " thinking" end
  return label
end

-- Always-on Claude daemon -------------------------------------------------
--
-- A long-lived `claude -p --input-format stream-json` child of Hammerspoon.
-- It is reached only through its stdin/stdout pipes (no socket, no port), so
-- nothing but this Hammerspoon process can send it work. Skipping CLI start-up
-- on every request is what makes it fast. It is recycled after a few jobs so
-- earlier texts do not pile up as context, and restarted if it dies.

-- Identifies our process when cleaning up a daemon orphaned by a reload.
local DAEMON_MARKER = "Translate.spoon-daemon"
local DAEMON_PID_KEY = "Translate.spoon.daemonPid"
local DAEMON_SYSTEM_PROMPT = DAEMON_MARKER .. ": You are a translation and writing engine. "
  .. "Every user message is a separate job, unrelated to any earlier message. "
  .. "It holds an <instruction> and a <text>; \"the user message\" in the instruction means the <text>. "
  .. "Apply the instruction to the text and output ONLY the result, without the tags, "
  .. "commentary, explanation or surrounding quotes."

local daemon = { task = nil, buffer = "", pending = nil, jobs = 0, chars = 0,
                 failures = 0, restartTimer = nil, cleaned = false }
local startDaemon

local function finishPending(err, result)
  local pending = daemon.pending
  if not pending then return end
  daemon.pending = nil
  if pending.timer then pending.timer:stop() end
  pending.done(err, result)
end

local function stopDaemon()
  local t = daemon.task
  daemon.task = nil
  daemon.buffer = ""
  if t and t:isRunning() then t:terminate() end
end

local function restartDaemonAfter(delay)
  if daemon.restartTimer then daemon.restartTimer:stop() end
  daemon.restartTimer = hs.timer.doAfter(delay, function()
    daemon.restartTimer = nil
    startDaemon()
  end)
end

local function handleDaemonLine(line)
  local ok, event = pcall(hs.json.decode, line)
  if not ok or type(event) ~= "table" or event.type ~= "result" then return end

  if event.is_error then
    finishPending("claude daemon: " .. tostring(event.result or event.subtype or "error"))
  else
    daemon.failures = 0
    finishPending(nil, trim(type(event.result) == "string" and event.result or ""))
  end

  if daemon.jobs >= obj.claudeDaemonMaxJobs or daemon.chars >= obj.claudeDaemonMaxChars then
    stopDaemon()
    startDaemon()
  end
end

startDaemon = function()
  if daemon.task and daemon.task:isRunning() then return true end
  local claude = findClaude()
  if not claude then return false end

  daemon.jobs, daemon.chars, daemon.buffer = 0, 0, ""
  local t
  t = hs.task.new(claude, function(exitCode, _, stderr)
    if daemon.task ~= t then return end -- a recycled process
    daemon.task = nil
    local detail = trim(stderr or "")
    if detail == "" then detail = "exit code " .. tostring(exitCode) end
    finishPending("claude daemon exited: " .. detail)
    daemon.failures = daemon.failures + 1
    restartDaemonAfter(math.min(300, 2 ^ daemon.failures))
  end, function(_, stdout)
    if daemon.task ~= t then return false end
    daemon.buffer = daemon.buffer .. (stdout or "")
    while true do
      local line, rest = daemon.buffer:match("^([^\n]*)\n(.*)$")
      if not line then break end
      daemon.buffer = rest
      handleDaemonLine(line)
    end
    return true
  end, claudeArgs(DAEMON_SYSTEM_PROMPT,
    { "--input-format", "stream-json", "--output-format", "stream-json", "--verbose" }))

  t:setWorkingDirectory(os.getenv("TMPDIR") or "/tmp")
  if not t:start() then return false end
  daemon.task = t
  hs.settings.set(DAEMON_PID_KEY, t:pid())
  return true
end

-- Kill the daemon left over from before a Hammerspoon reload (only the PID we
-- recorded, and only if it is still that claude daemon), then start ours.
local function cleanAndStartDaemon()
  local pid = tonumber(hs.settings.get(DAEMON_PID_KEY))
  if pid then
    local command = hs.execute("/bin/ps -p " .. pid .. " -o command= 2>/dev/null") or ""
    if command:find("claude", 1, true) and command:find(DAEMON_MARKER, 1, true) then
      hs.execute("/bin/kill " .. pid)
    end
    hs.settings.clear(DAEMON_PID_KEY)
  end
  daemon.cleaned = true
  startDaemon()
end

PROVIDERS.claudeDaemon = function(systemPrompt, text, done)
  if not obj.claudeDaemon then return "disabled" end
  if not daemon.cleaned then return "still starting" end
  if not startDaemon() then return "could not start claude CLI" end

  local content = "<instruction>\n" .. systemPrompt .. "\n</instruction>\n<text>\n" .. text .. "\n</text>"
  local message = {
    type = "user",
    message = { role = "user", content = { { type = "text", text = content } } },
  }

  daemon.jobs = daemon.jobs + 1
  daemon.chars = daemon.chars + #content
  daemon.pending = {
    done = function(err, result) done(err, result, claudeLabel() .. " · daemon") end,
    timer = hs.timer.doAfter(obj.claudeDaemonTimeout, function()
      finishPending("claude daemon: timed out after " .. obj.claudeDaemonTimeout .. "s")
      stopDaemon()
      startDaemon()
    end),
  }
  daemon.task:setInput(hs.json.encode(message) .. "\n")
end

PROVIDERS.claude = function(systemPrompt, text, done)
  local claude = findClaude()
  if not claude then return "CLI not found" end

  local args = claudeArgs(systemPrompt, { "--output-format", "text" })

  local timer
  local timedOut = false
  task = hs.task.new(claude, function(exitCode, stdout, stderr)
    if timer then timer:stop() end
    task = nil
    if timedOut then
      return done("claude: timed out after " .. obj.timeout .. "s")
    end
    if exitCode ~= 0 then
      local detail = trim(stderr or "")
      if detail == "" then detail = trim(stdout or "") end
      if detail == "" then detail = "exited with code " .. tostring(exitCode) end
      return done("claude: " .. detail)
    end
    done(nil, trim(stdout or ""), claudeLabel())
  end, args)

  task:setWorkingDirectory(os.getenv("TMPDIR") or "/tmp")
  task:setInput(text)
  if not task:start() then
    task = nil
    return "could not run " .. claude
  end
  timer = hs.timer.doAfter(obj.timeout, function()
    if task and task:isRunning() then
      timedOut = true
      task:terminate()
    end
  end)
end

PROVIDERS.opencode = function(systemPrompt, text, done)
  local apiKey = getApiKey()
  if not apiKey then
    return "no API key (security add-generic-password -s " .. KEYCHAIN_SERVICE .. " -a $USER -w)"
  end

  local request = {
    model = MODEL,
    messages = {
      { role = "system", content = systemPrompt },
      { role = "user", content = text },
    },
  }
  if obj.thinking == "off" then
    request.thinking = { type = "disabled" }
  else
    request.thinking = { type = "enabled" }
    request.reasoning_effort = obj.thinking
  end

  curlJson(obj.baseUrl .. "/chat/completions", "Authorization: Bearer " .. apiKey,
    { "x-opencode-session: " .. SESSION_ID }, hs.json.encode(request), function(err, body)
      if err then return done("opencode: " .. err) end
      local ok, decoded = pcall(hs.json.decode, body)
      local choice = ok and type(decoded) == "table" and type(decoded.choices) == "table" and decoded.choices[1]
      local content = type(choice) == "table" and type(choice.message) == "table" and choice.message.content
      done(nil, type(content) == "string" and trim(content) or "", MODEL .. " · " .. obj.thinking .. " thinking")
    end)
end

PROVIDERS.gemini = function(systemPrompt, text, done)
  local apiKey = getGeminiApiKey()
  if not apiKey then
    return "no API key (security add-generic-password -s " .. GEMINI_KEYCHAIN_SERVICE .. " -a $USER -w)"
  end

  local request = {
    system_instruction = { parts = { { text = systemPrompt } } },
    contents = { { role = "user", parts = { { text = text } } } },
  }

  curlJson(GEMINI_BASE_URL .. obj.geminiModel .. ":generateContent", "x-goog-api-key: " .. apiKey,
    nil, hs.json.encode(request), function(err, body)
      if err then return done("gemini: " .. err) end
      local ok, decoded = pcall(hs.json.decode, body)
      local candidate = ok and type(decoded) == "table" and type(decoded.candidates) == "table" and decoded.candidates[1]
      local parts = type(candidate) == "table" and type(candidate.content) == "table" and candidate.content.parts
      local result = ""
      if type(parts) == "table" then
        for _, part in ipairs(parts) do
          if type(part.text) == "string" and not part.thought then result = result .. part.text end
        end
      end
      done(nil, trim(result), obj.geminiModel)
    end)
end

local function complete(progressLabel, title, systemPrompt, text)
  if busy then
    fail("a translation is already running")
    return
  end
  if #text > obj.maxSelectionLength then
    fail("text too long (" .. #text .. " characters)")
    return
  end

  closePopup()
  busy = true
  progress = hs.alert.show(progressLabel, 3600)

  local startTime = hs.timer.secondsSinceEpoch()
  local errors = {}
  local index = 0

  local tryNext
  tryNext = function()
    index = index + 1
    local name = obj.providers[index]
    if not name then
      busy = false
      obj.lastResult = { errors = errors, elapsed = hs.timer.secondsSinceEpoch() - startTime }
      fail(#errors > 0 and table.concat(errors, "\n") or "no providers configured")
      return
    end

    local provider = PROVIDERS[name]
    if not provider then
      table.insert(errors, "unknown provider: " .. tostring(name))
      return tryNext()
    end

    local unavailable = provider(systemPrompt, text, function(err, result, modelLabel)
      if not err and (result == nil or result == "") then
        err = name .. ": empty response"
      end
      if err then
        table.insert(errors, err)
        return tryNext()
      end

      busy = false
      if progress then
        hs.alert.closeSpecific(progress)
        progress = nil
      end
      local elapsed = hs.timer.secondsSinceEpoch() - startTime
      obj.lastResult = { provider = name, model = modelLabel, elapsed = elapsed, text = result, errors = errors }
      hs.pasteboard.setContents(result)
      showPopup(title, text, result, string.format("%.2fs", elapsed), modelLabel)
    end)

    if type(unavailable) == "string" then
      table.insert(errors, name .. ": " .. unavailable)
      return tryNext()
    end
  end

  tryNext()
end

--- Translate:translate(direction)
--- Method
--- Translate the current selection.
---
--- Parameters:
---  * direction - "ja2en", "en2ja" or "auto2vi"
---
--- Returns:
---  * The Translate object
function obj:translate(direction)
  if not LANGUAGES[direction] then
    fail("unknown direction: " .. tostring(direction))
    return self
  end

  if busy then
    fail("a translation is already running")
    return self
  end

  local text = getSelection()
  if not text or text:match("^%s*$") then
    fail("no text selected")
    return self
  end

  return self:translateText(direction, text)
end

--- Translate:translateText(direction, text)
--- Method
--- Translate a given string, without touching the current selection.
---
--- Parameters:
---  * direction - "ja2en", "en2ja" or "auto2vi"
---  * text - the string to translate
---
--- Returns:
---  * The Translate object
function obj:translateText(direction, text)
  local lang = LANGUAGES[direction]
  if not lang then
    fail("unknown direction: " .. tostring(direction))
    return self
  end

  if type(text) ~= "string" or text:match("^%s*$") then
    fail("nothing to translate")
    return self
  end

  local instruction
  if lang.from then
    instruction = string.format("Translate the user message from %s to %s. ", lang.from, lang.to)
  else
    instruction = string.format(
      "The user message may be written in any language (Japanese, Chinese, English, etc.). "
        .. "Translate it into %s. Your output MUST be written in %s, never in the source language "
        .. "or any other language. ", lang.to, lang.to)
  end
  local systemPrompt = "You are a translation engine. " .. instruction
    .. "Preserve the original formatting, line breaks and any code or markup verbatim. "
    .. "Output ONLY the translation, with no commentary, no explanation and no surrounding quotes."

  complete(lang.label .. " translating…", lang.label, systemPrompt, text)
  return self
end

--- Translate.chooseTimeout
--- Variable
--- Seconds to wait for 1, 2 or 3 after the choose hotkey before cancelling.
obj.chooseTimeout = 5

local function exitChooser()
  if chooserTimer then
    chooserTimer:stop()
    chooserTimer = nil
  end
  if chooserAlert then
    hs.alert.closeSpecific(chooserAlert)
    chooserAlert = nil
  end
  if chooserModal then
    chooserModal:exit()
    chooserModal:delete()
    chooserModal = nil
  end
end

--- Translate:chooseAndTranslate()
--- Method
--- Copy the current selection, then ask for the direction:
--- press 1 for Japanese → English, 2 for English → Japanese,
--- 3 for auto-detect → Vietnamese, Esc to cancel.
---
--- Returns:
---  * The Translate object
function obj:chooseAndTranslate()
  exitChooser()

  if busy then
    fail("a translation is already running")
    return self
  end

  local text = getSelection()
  if not text or text:match("^%s*$") then
    fail("no text selected")
    return self
  end

  chooserModal = hs.hotkey.modal.new()
  local function pick(direction)
    return function()
      exitChooser()
      self:translateText(direction, text)
    end
  end
  chooserModal:bind({}, "1", pick("ja2en"))
  chooserModal:bind({}, "2", pick("en2ja"))
  chooserModal:bind({}, "pad1", pick("ja2en"))
  chooserModal:bind({}, "pad2", pick("en2ja"))
  chooserModal:bind({}, "3", pick("auto2vi"))
  chooserModal:bind({}, "pad3", pick("auto2vi"))
  chooserModal:bind({}, "escape", exitChooser)
  chooserModal:enter()

  chooserAlert = hs.alert.show("Translate:  1 = JA → EN    2 = EN → JA    3 = Auto → VI    Esc = cancel", obj.chooseTimeout)
  chooserTimer = hs.timer.doAfter(obj.chooseTimeout, exitChooser)
  return self
end

--- Translate:polish()
--- Method
--- Polish the current selection to improve grammar, clarity, and style.
---
--- Returns:
---  * The Translate object
function obj:polish()
  if busy then
    fail("a translation is already running")
    return self
  end

  local text = getSelection()
  if not text or text:match("^%s*$") then
    fail("no text selected")
    return self
  end

  return self:polishText(text)
end

--- Translate:polishText(text)
--- Method
--- Polish a given string, without touching the current selection.
---
--- Parameters:
---  * text - the string to polish
---
--- Returns:
---  * The Translate object
function obj:polishText(text)
  if type(text) ~= "string" or text:match("^%s*$") then
    fail("nothing to polish")
    return self
  end

  local systemPrompt =
    "You are a writing assistant. Polish the user message to improve grammar, "
      .. "clarity, and style while preserving the original meaning, tone, and formatting. "
      .. "Preserve the original language. "
      .. "Output ONLY the polished text, with no commentary, no explanation and no surrounding quotes."

  complete("Polishing…", "Polish", systemPrompt, text)
  return self
end

--- Translate:bindHotkeys(mapping)
--- Method
--- Bind hotkeys for this spoon.
---
--- Parameters:
---  * mapping - a table containing hotkey objifier/key details for the following items:
---    * ja2en - translate the selection from Japanese to English
---    * en2ja - translate the selection from English to Japanese
---    * auto2vi - translate the selection from any language (auto-detected) to Vietnamese
---    * choose - ask for the direction (1 = JA → EN, 2 = EN → JA, 3 = Auto → VI), then translate the selection
---    * polish - polish the current selection to improve grammar and clarity
---
--- Returns:
---  * The Translate object
function obj:bindHotkeys(mapping)
  hs.spoons.bindHotkeysToSpec({
    ja2en = function() self:translate("ja2en") end,
    en2ja = function() self:translate("en2ja") end,
    auto2vi = function() self:translate("auto2vi") end,
    choose = function() self:chooseAndTranslate() end,
    polish = function() self:polish() end,
  }, mapping)
  return self
end

--- Translate.lastResult
--- Variable
--- Details of the last job: provider, model, elapsed seconds, text, errors.
obj.lastResult = nil

--- Translate:init()
--- Method
--- Called by hs.loadSpoon. Starts the Claude daemon on the next run loop, so
--- settings changed right after hs.loadSpoon still apply.
function obj:init()
  daemon.initTimer = hs.timer.doAfter(0, function()
    daemon.initTimer = nil
    if obj.claudeDaemon then
      cleanAndStartDaemon()
    else
      daemon.cleaned = true
    end
  end)
  return self
end

--- Translate:daemonPid()
--- Method
--- Process ID of the running Claude daemon, or nil.
function obj:daemonPid()
  return daemon.task and daemon.task:isRunning() and daemon.task:pid() or nil
end

--- Translate:stopDaemon()
--- Method
--- Stop the Claude daemon. It starts again on the next translation.
function obj:stopDaemon()
  stopDaemon()
  return self
end

return obj
