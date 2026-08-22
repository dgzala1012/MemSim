/* ==========================================================================
   Memory Management Simulator — engine
   Builds on the original Process / MemControlBlock / Heap design:
     - Heap is a doubly linked list of MemControlBlocks (same as before).
     - Allocation still splits a block when there is leftover space, and a
       fixed memControlBlockSize models the bookkeeping overhead every real
       allocator pays for.
   New in this version:
     - Blocks are now COALESCED back together when a process ends, so
       neighbouring free blocks merge into one bigger hole (the original
       version left them fragmented forever).
     - Next Fit algorithm, alongside First Fit / Best Fit / Worst Fit.
     - The search itself is animated: each tick, a process being placed
       visibly scans candidate blocks before one is chosen, so you can see
       *why* the algorithm picked what it picked.
     - Live Total / Used / Free / Fragmentation stats, and a process table
       with a Waiting/Running status and a manual terminate button.
   ========================================================================== */

var allocationType = "best";
// options: "first", "best", "worst", "next"

var SPEED_MS = 130;         // per-block scan highlight duration
var TICK_MS  = 1000;        // simulated clock tick length (unchanged cadence)

function Process(size, time) {
	this.size = size;
	this.timeLeft = time;
	this.totalTime = time;
	this.allocatedBlock = null;
	this.id = processID;
	this.color = PALETTE[processID % PALETTE.length];

	processID += 1;

	this.isAllocated = function() {
		return this.allocatedBlock != null;
	};

	this.tick = function() {
		this.timeLeft -= 1;
	};
};

var PALETTE = ['#4C8DFF','#8B7CFF','#43C6E8','#FFB84C','#FF6FA5','#5CE0C6','#B98CFF','#6FE0FF','#F2C744','#7FE0A0'];

function MemControlBlock(size) {
	this.size = size;
	this.process = null;
	this.available = true;
	this.next = null;
	this.prev = null;
	this.fromPartition = false; // whether height needs the control-block overhead added
	this.el = null;              // reused DOM element (enables smooth transitions)
	this.labelEl = null;

	this.setProcess = function(process) {
		if (process == null) {
			this.process = null;
			this.available = true;
		} else {
			this.process = process;
			this.available = false;
		};
	};
};

// Simulates memory as a linked list of control blocks
function Heap() {
	this.head = null;
	this.size = 0;
	this.nextFitPointer = null;

	this.toArray = function(){
		var arr = [];
		var block = this.head;
		while (block != null){ arr.push(block); block = block.next; }
		return arr;
	};

	// Pure selection logic — returns the chosen block, or null. No side effects.
	this.searchOrder = function(process){
		var arr = this.toArray();
		if (allocationType === "next"){
			var startIdx = 0;
			if (this.nextFitPointer){
				var idx = arr.indexOf(this.nextFitPointer);
				startIdx = (idx === -1) ? 0 : idx;
			}
			return arr.slice(startIdx).concat(arr.slice(0, startIdx));
		}
		return arr;
	};

	this.evaluate = function(order, process){
		var selected = null;
		if (allocationType === "first" || allocationType === "next"){
			for (var i=0;i<order.length;i++){
				if (order[i].available && order[i].size >= process.size){ selected = order[i]; break; }
			}
		} else if (allocationType === "best"){
			for (var i=0;i<order.length;i++){
				var b = order[i];
				if (b.available && b.size >= process.size){
					if (selected == null || b.size < selected.size) selected = b;
				}
			}
		} else if (allocationType === "worst"){
			for (var i=0;i<order.length;i++){
				var b = order[i];
				if (b.available && b.size >= process.size){
					if (selected == null || b.size > selected.size) selected = b;
				}
			}
		}
		return selected;
	};

	this.commit = function(selectedBlock, process){
		var spaceLeftover = selectedBlock.size - (process.size + memControlBlockSize);

		if (spaceLeftover > 0){
			var newBlock = new MemControlBlock(spaceLeftover);
			var nextBlock = selectedBlock.next;

			if (nextBlock != null){
				nextBlock.prev = newBlock;
				newBlock.next = nextBlock;
			}

			selectedBlock.next = newBlock;
			newBlock.prev = selectedBlock;
			selectedBlock.size = process.size;
			newBlock.fromPartition = true;
		}

		selectedBlock.setProcess(process);
		process.allocatedBlock = selectedBlock;
		selectedBlock.justAllocated = true;

		if (allocationType === "next") this.nextFitPointer = selectedBlock;
	};

	// Animated allocation attempt: highlights candidates before committing.
	this.requestAllocationAnimated = async function(process){
		var order = this.searchOrder(process);
		var selected = this.evaluate(order, process);

		for (var i=0;i<order.length;i++){
			var node = order[i];
			if (!node.el) continue;
			node.el.classList.add('scanning');
			await sleep(SPEED_MS);
			node.el.classList.remove('scanning');
			if (node === selected) break; // stop scanning once we reach (and confirm) the winner
		}

		if (selected == null) return false;
		this.commit(selected, process);
		return true;
	};

	this.deallocateProcess = function(process) {
		if (process.allocatedBlock != null){
			var block = process.allocatedBlock;
			block.setProcess(null);
			block.justFreed = true;
			process.allocatedBlock = null;
			this.coalesce(block);
		}
	};

	// Merge a newly-freed block with any free neighbours so holes don't
	// fragment forever — this is what the original version was missing.
	this.coalesce = function(block){
		if (block.next && block.next.available){
			var n = block.next;
			if (this.nextFitPointer === n) this.nextFitPointer = block;
			block.size += n.size;
			block.next = n.next;
			if (n.next) n.next.prev = block;
			if (n.el) n.el.remove();
		}
		if (block.prev && block.prev.available){
			var p = block.prev;
			if (this.nextFitPointer === block) this.nextFitPointer = p;
			p.size += block.size;
			p.next = block.next;
			if (block.next) block.next.prev = p;
			if (block.el) block.el.remove();
		}
	};

	this.add = function(block) {
		if (this.head == null) {
			this.head = block;
		} else {
			block.next = this.head;
			this.head.prev = block;
			this.head = block;
		};

		this.size += block.size;
	}

	// Live fragmentation figures used by the stats strip
	this.stats = function(){
		var arr = this.toArray();
		var used = 0, free = 0, holes = 0, largest = 0;
		arr.forEach(function(b){
			if (b.available){ free += b.size; holes += 1; if (b.size > largest) largest = b.size; }
			else { used += b.size; }
		});
		var frag = free > 0 ? Math.round((1 - largest/free) * 100) : 0;
		return { used: used, free: free, holes: holes, largest: largest, frag: frag, total: used+free };
	};

	this.repaint = function() {
		var arr = this.toArray();
		var seen = [];

		arr.forEach(function(block){
			var height = ((block.size/heap.size)*100);
			if (block.fromPartition) height += (memControlBlockSize/heap.size)*100;

			if (!block.el){
				block.el = document.createElement("div");
				block.el.setAttribute("id", "block");
				block.labelEl = document.createElement("div");
				block.labelEl.setAttribute("id", "blockLabel");
				block.el.appendChild(block.labelEl);
				memoryDiv.appendChild(block.el);
			}

			block.el.style.height = (height + "%");
			block.el.className = block.available ? "available" : "unavailable";
			block.el.style.background = block.available ? "" : block.process.color;

			block.labelEl.style.display = (height <= 2.2) ? "none" : "block";
			if (block.available){
				block.labelEl.innerHTML = block.size + "K<small>free</small>";
				block.el.title = "Free block — " + block.size + "K";
			} else {
				block.labelEl.innerHTML = "P" + block.process.id + "<small>" + block.size + "K</small>";
				block.el.title = "P" + block.process.id + " — " + block.size + "K, " + Math.max(block.process.timeLeft,0) + " ticks left";
			}

			if (block.justAllocated){
				block.el.classList.remove('just-allocated'); void block.el.offsetWidth; block.el.classList.add('just-allocated');
				block.justAllocated = false;
			}
			if (block.justFreed){
				block.el.classList.remove('just-freed'); void block.el.offsetWidth; block.el.classList.add('just-freed');
				block.justFreed = false;
			}

			seen.push(block);
		});

		// remove DOM nodes for blocks that no longer exist (merged away)
		Array.prototype.slice.call(memoryDiv.children).forEach(function(el){
			var stillThere = seen.some(function(b){ return b.el === el; });
			if (!stillThere) el.remove();
		});
	};
};

function sleep(ms){ return new Promise(function(res){ setTimeout(res, ms); }); }

/* -------------------- logging -------------------- */
function log(string, type) {
	var span = document.createElement('div');
	if (type) span.className = 'log-' + type;
	span.innerHTML = string;
	logBox.appendChild(span);
	logBox.scrollTop = logBox.scrollHeight;
	while (logBox.children.length > 200) logBox.removeChild(logBox.firstChild);
}

/* -------------------- process table -------------------- */
function addProcessToTable(process) {
	var row = document.createElement("tr");
	row.setAttribute("id", "process" + process.id);

	var colName = document.createElement("td");
	colName.innerHTML = "P" + process.id;

	var colSize = document.createElement("td");
	colSize.innerHTML = process.size;

	var colTime = document.createElement("td");
	colTime.setAttribute("id", "process" + process.id + "timeLeft");
	colTime.innerHTML = process.timeLeft;

	var colStatus = document.createElement("td");
	colStatus.setAttribute("id", "process" + process.id + "status");
	colStatus.innerHTML = '<span class="statusBadge waiting">waiting</span>';

	var colKill = document.createElement("td");
	var killBtn = document.createElement("button");
	killBtn.className = "killBtn";
	killBtn.innerHTML = "&#10005;";
	killBtn.title = "Terminate process";
	killBtn.onclick = function(){ terminateProcess(process); };
	colKill.appendChild(killBtn);

	row.appendChild(colName);
	row.appendChild(colSize);
	row.appendChild(colTime);
	row.appendChild(colStatus);
	row.appendChild(colKill);

	processTable.appendChild(row);
};

function removeProcessFromTable(process) {
	var row = document.getElementById("process" + process.id);
	if (row) processTable.removeChild(row);
};

function refreshTable() {
	for (var i=0; i<processes.length; i++) {
		var process = processes[i];
		var timeCell = document.getElementById("process" + process.id + "timeLeft");
		var statusCell = document.getElementById("process" + process.id + "status");
		if (timeCell) timeCell.innerHTML = Math.max(process.timeLeft, 0);
		if (statusCell){
			statusCell.innerHTML = process.isAllocated()
				? '<span class="statusBadge running">running</span>'
				: '<span class="statusBadge waiting">waiting</span>';
		}
	};
};

function terminateProcess(process){
	if (process.isAllocated()){
		heap.deallocateProcess(process);
		log("Terminated: P" + process.id + " (memory freed)", "warn");
	} else {
		log("Removed P" + process.id + " from the waiting queue", "info");
	}
	var idx = processes.indexOf(process);
	if (idx > -1) processes.splice(idx, 1);
	removeProcessFromTable(process);
	heap.repaint();
	refreshStats();
}

/* -------------------- stats strip -------------------- */
function refreshStats(){
	var s = heap.stats();
	document.getElementById('statTotal').textContent = s.total + 'K';
	document.getElementById('statUsed').textContent = s.used + 'K';
	document.getElementById('statFree').textContent = s.free + 'K';
	document.getElementById('statFrag').textContent = s.frag + '%';

	var pill = document.getElementById('fragPill');
	pill.classList.remove('ok','warn','danger');
	pill.classList.add(s.frag > 40 ? 'danger' : (s.frag > 15 ? 'warn' : 'ok'));
}

/* -------------------- form handling -------------------- */
document.getElementById("processForm").onsubmit = function () {
	allocationType = document.getElementById("algorithm").value;
	var elements = this.elements;

	var inProcessSize = elements.namedItem("processSize");
	var inProcessTime = elements.namedItem("processTime");

	var sizeVal = parseInt(inProcessSize.value, 10);
	var timeVal = parseInt(inProcessTime.value, 10);

	if (!sizeVal || sizeVal <= 0){
		flashInvalid(inProcessSize);
		log("Enter a valid process size.", "error");
		return false;
	}
	if (!timeVal || timeVal <= 0){
		flashInvalid(inProcessTime);
		log("Enter a valid process time.", "error");
		return false;
	}

	var process = new Process(sizeVal, timeVal);
	processes.push(process);
	addProcessToTable(process);

	log("Requesting: P" + process.id + " needs " + process.size + "K (" + allocationType + " fit)", "action");

	inProcessSize.value = "";
	inProcessTime.value = "";

	// Try to place it immediately with the full scanning animation so the
	// chosen algorithm's behaviour is visible right away.
	heap.requestAllocationAnimated(process).then(function(ok){
		if (ok){
			log("Allocated P" + process.id + " (" + process.size + "K)", "success");
		} else {
			log("P" + process.id + " is waiting — no block big enough yet.", "warn");
		}
		heap.repaint();
		refreshTable();
		refreshStats();
	});

	return false;
};

function flashInvalid(input){
	input.classList.remove('invalid');
	void input.offsetWidth;
	input.classList.add('invalid');
}

/* -------------------- reset -------------------- */
document.getElementById("resetBtn").onclick = function(){
	processes.forEach(function(p){ removeProcessFromTable(p); });
	processes = [];
	processID = 0;

	memoryDiv.innerHTML = "";
	heap = new Heap();
	blockSizes.forEach(function(sz){ heap.add(new MemControlBlock(sz)); });

	logBox.innerHTML = "DEBUG LOG<br>";
	heap.repaint();
	refreshStats();
	log("Simulation reset.", "action");
};

/* -------------------- globals + boot -------------------- */
var logBox = document.getElementById("logBox");
var memoryDiv = document.getElementById("memory");
var processTable = document.getElementById("processTable");

var memControlBlockSize = 16;
var processID = 0;
var processes = [];
var busyTick = false;

var heap = new Heap();
var blockSizes = [256,256,256,256];

blockSizes.forEach(function(sz){ heap.add(new MemControlBlock(sz)); });

// Draw initial heap
heap.repaint();
refreshStats();
log("Simulator ready — " + heap.size + "K across " + blockSizes.length + " initial blocks.", "success");

// Main simulation loop. Uses a self-scheduling async loop (instead of a
// plain setInterval) so an in-progress allocation animation can never
// overlap with the next tick.
async function loop(){
	if (!busyTick){
		busyTick = true;
		await runTick();
		busyTick = false;
	}
	setTimeout(loop, TICK_MS);
}

async function runTick(){
	// age running processes, free anything whose time is up
	var expired = [];
	for (var i=0;i<processes.length;i++){
		var p = processes[i];
		if (p.isAllocated()){
			p.tick();
			if (p.timeLeft < 1) expired.push(p);
		}
	}
	expired.forEach(function(p){
		heap.deallocateProcess(p);
		log("P" + p.id + " finished its lifetime — memory freed.", "warn");
		var idx = processes.indexOf(p);
		if (idx > -1) processes.splice(idx, 1);
		removeProcessFromTable(p);
	});

	// try to place anything still waiting (quietly — the big scan animation
	// already played when the process was first submitted)
	var waiting = processes.filter(function(p){ return !p.isAllocated(); });
	for (var j=0;j<waiting.length;j++){
		await heap.requestAllocationAnimated(waiting[j]);
	}

	refreshTable();
	heap.repaint();
	refreshStats();
}

setTimeout(loop, TICK_MS);

// Register Service Worker
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js')
      .then((reg) => console.log('Service worker registered.', reg))
      .catch((err) => console.log('Service worker registration failed.', err));
  });
}
