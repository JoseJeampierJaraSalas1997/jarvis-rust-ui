#!/bin/bash
# uso: medir.sh <etiqueta> <segundos> [env...]  -> results/<etiqueta>.*
cd "$(dirname "$0")"; mkdir -p results; E=$1; S=$2; shift 2
B=src-tauri/target/release/ui-tauri
nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader,nounits > results/$E.gpu_base 2>&1
env JARVIS_UI_SIM=ciclo JARVIS_UI_DEBUG=1 "$@" $B > results/$E.log 2>&1 & PID=$!
sleep 4
: > results/$E.gpu; : > results/$E.rss
for i in $(seq 1 $S); do
  nvidia-smi --query-gpu=utilization.gpu,memory.used --format=csv,noheader,nounits >> results/$E.gpu
  kids=$(pgrep -P $PID | tr '\n' ' ')
  for k in $kids; do kids="$kids $(pgrep -P $k | tr '\n' ' ')"; done
  r=0; for p in $PID $kids; do v=$(awk '/VmRSS/{print $2}' /proc/$p/status 2>/dev/null); r=$((r+${v:-0})); done
  echo "$r" >> results/$E.rss
  sleep 1
done
nvidia-smi --query-compute-apps=pid,process_name,used_memory --format=csv,noheader > results/$E.apps 2>&1
nvidia-smi pmon -c 1 > results/$E.pmon 2>&1
echo "pids: $PID $kids" > results/$E.pids; ps -o pid,comm,rss -p "$(echo $PID $kids | tr ' ' ',')" >> results/$E.pids 2>&1
alive=1; kill -0 $PID 2>/dev/null || alive=0; echo "vivo_al_final=$alive" >> results/$E.pids
kill $PID 2>/dev/null; sleep 1; kill -9 $PID 2>/dev/null; pkill -9 -f WebKitWebProcess.*ui-tauri 2>/dev/null
python3 - "$E" <<'P'
import sys,re,statistics as st
e=sys.argv[1]; d='results/'
g=[l.split(',') for l in open(d+e+'.gpu') if ',' in l]; u=[int(a) for a,b in g]; m=[int(b) for a,b in g]
b=open(d+e+'.gpu_base').read().split(','); r=[int(x)/1024 for x in open(d+e+'.rss') if x.strip()]
log=open(d+e+'.log').read(); f=[float(x) for x in re.findall(r'FPS ([\d.]+)',log)]
L=re.findall(r'LATENCIA n=(\d+) p50=([\d.]+)ms p95=([\d.]+)ms',log)
print(f"{e}: base gpu%={b[0].strip()} vram={b[1].strip()}MiB | gpu% med={st.median(u) if u else 'NA'} max={max(u) if u else 'NA'} | vram med={st.median(m) if m else 'NA'} max={max(m) if m else 'NA'} delta_max={max(m)-int(b[1]) if m else 'NA'}MiB | RSS MiB med={st.median(r) if r else 'NA':.0f} max={max(r) if r else 0:.0f} | FPS n={len(f)} med={st.median(f) if f else 'NA'} min={min(f) if f else 'NA'} | lat {L[-3:] if L else 'NA'}")
P
