#!/bin/bash
{
  read -r model
  read -r effort
  read -r pct
  read -r tokens
  read -r five_pct
  read -r five_reset
  read -r transcript
} < <(jaq -r '.model.display_name, (.effort.level // ""), (.context_window.used_percentage // ""), (.context_window.total_input_tokens // 0), (.rate_limits.five_hour.used_percentage // ""), (.rate_limits.five_hour.resets_at // ""), (.transcript_path // "")')

# Output speed of the last model response: its output tokens over the time from
# the API request to the last content block being written (includes time to first token)
tps=""
if [ -n "$transcript" ] && [ -f "$transcript" ]; then
  # Parse only the end of the transcript: the last 256 KB, or the last 400 lines when
  # a large tool result pushes the last response out of that window
  tps_of() { jaq -nRr '
    def t: .timestamp | (.[0:19] + "Z" | fromdateiso8601) + ((.[20:23] | tonumber? // 0) / 1000);
    [inputs | fromjson? | select(.type == "assistant" or .type == "api-request")] as $e
    | ($e | map(select(.type == "assistant" and .message.id != null)) | last) as $last
    | if $last == null then empty else
        ($e | map(select(.type == "assistant" and .message.id == $last.message.id))) as $m
        | ($m | map(.message.usage.output_tokens // 0) | max) as $out
        | ($m[0] | t) as $first
        | ($m | last | t) as $end
        | ([$e[] | select(.type == "api-request") | t | select(. <= $first)] | max) as $start
        | if $start != null and $end > $start then ($out / ($end - $start) | floor) else empty end
      end' 2>/dev/null; }
  tps=$(tail -c 262144 "$transcript" | tps_of)
  [ -z "$tps" ] && tps=$(tail -n 400 "$transcript" | tps_of)
fi

fmt=$(awk -v t="$tokens" 'BEGIN{ if (t>=1000000) printf "%.1fM", t/1000000; else if (t>=1000) printf "%.1fk", t/1000; else printf "%d", t }')

p=$(printf '%.0f' "${pct:-0}")
[ -z "$pct" ] && fmt=0

color_for() {
  if [ "$1" -ge 80 ]; then printf '\033[1;31m'
  elif [ "$1" -ge 50 ]; then printf '\033[1;33m'
  else printf '\033[1;32m'; fi
}

pc=$(color_for "$p")

eff=""
if [ -n "$effort" ]; then
  case "$effort" in
    low)    ec='\033[34m' ;;    # blue
    medium) ec='\033[32m' ;;    # green
    high)   ec='\033[33m' ;;    # yellow
    xhigh)  ec='\033[1;33m' ;;  # bold yellow
    max)    ec='\033[1;31m' ;;  # bold red
    *)      ec='\033[2m' ;;     # dim
  esac
  eff=$(printf " ${ec}%s\033[0m" "$effort")
fi

left_part=$(printf '\033[1;36m%s\033[0m%s \033[2m|\033[0m \033[35m%s\033[0m %s(%s%%)\033[0m' "$model" "$eff" "$fmt" "$pc" "$p")
[ -n "$tps" ] && left_part+=$(printf ' \033[2m|\033[0m \033[34m%s tok/s\033[0m' "$tps")
right_part=""

# 5-hour session usage (only present for Claude.ai subscribers, after first API response)
if [ -n "$five_pct" ]; then
  fp=$(printf '%.0f' "$five_pct")
  fc=$(color_for "$fp")
  reset=""
  if [ -n "$five_reset" ]; then
    left=$(( ${five_reset%.*} - $(date +%s) ))
    if [ "$left" -gt 0 ]; then
      reset=$(printf ' \033[2m↻%dh%02dm\033[0m' $((left / 3600)) $(((left % 3600) / 60)))
    fi
  fi
  right_part=$(printf '\033[2m5h\033[0m %s%s%%\033[0m%s' "$fc" "$fp" "$reset")
fi

# Visible width of a string (ANSI codes stripped, multibyte-aware)
vis_len() { printf '%s' "$1" | sed $'s/\033\\[[0-9;]*m//g' | LC_ALL=en_US.UTF-8 wc -m | tr -d ' '; }

# Terminal width: COLUMNS, then the controlling tty, else unknown
cols=${COLUMNS:-}
[ -z "$cols" ] && cols=$({ stty size </dev/tty; } 2>/dev/null | awk '{print $2}')
[ -z "$cols" ] && cols=$(tput cols 2>/dev/null)

printf '%s' "$left_part"
if [ -n "$right_part" ]; then
  # Margin accounts for Claude Code's status line padding
  margin=4
  gap=$(( ${cols:-0} - margin - $(vis_len "$left_part") - $(vis_len "$right_part") ))
  if [ "$gap" -ge 2 ]; then
    printf '%*s%s' "$gap" '' "$right_part"
  else
    printf ' \033[2m|\033[0m %s' "$right_part"
  fi
fi
