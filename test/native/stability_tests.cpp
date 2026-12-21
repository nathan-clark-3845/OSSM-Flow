#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <string>
#include <CommandProtocol.h>
#include <SerialFramer.h>
#include <streaming.h>
#include <AdaptiveRange.h>

static bool countAllocations = false;
static size_t allocationCount = 0;
void* operator new(size_t size) {
    if (countAllocations) ++allocationCount;
    void* p = std::malloc(size);
    if (!p) throw std::bad_alloc();
    return p;
}
void operator delete(void* p) noexcept { std::free(p); }
void operator delete(void* p, size_t) noexcept { std::free(p); }
static void check(bool condition, const char* description) {
    if (!condition) { std::fprintf(stderr, "FAIL: %s\n", description); std::exit(1); }
}
static void testStreaming() {
    LivePosition position;
    position.setDepth(4500);
    position.setStroke(1500);
    check(position.nextTarget(0).skip, "empty stream skips");
    position.reset(4500);
    check(position.addPosition(0, 200), "first command accepted");
    auto first = position.nextTarget(0);
    check(!first.skip && first.stroke == 3000 && first.speed >= 11249 && first.speed <= 11250, "first dequeue uses actual position");
    check(position.pending() == 0, "dequeue empties queue");
    check(position.addPosition(0, 0), "zero time remains compatible");
    auto repeated = position.nextTarget(1);
    check(!repeated.skip && repeated.speed > 0 && repeated.acceleration > 0, "repeat never sends zero profile");
    check(!position.addPosition(101, 200) && !position.addPosition(50, 120001), "invalid movement rejected");
    position.reset(3000);
    for (unsigned int i = 0; i < 20; ++i) position.addPosition(i, 200);
    check(position.pending() == 10 && position.overflows() == 10, "overflow bounded and counted");
    for (unsigned int i = 10; i < 20; ++i) check(position.nextTarget(i).stroke == int(3000 + i * 15), "overflow retains latest commands in order");
    check(position.nextTarget(20).skip, "queue drains fully");
    countAllocations = true;
    for (unsigned int i = 0; i < 1000000; ++i) {
        position.addPosition(i % 101, i % 120001);
        if (i % 7 == 0) position.clear();
        position.nextTarget(i);
        if (i % 31 == 0) for (unsigned int j = 0; j < 15; ++j) position.addPosition(j, 100);
    }
    countAllocations = false;
    check(allocationCount == 0 && position.pending() <= 10, "million-command stress uses zero heap allocations");
    position.reset(1234);
    check(position.pending() == 0 && position.nextTarget(0).skip, "restart discards stale motion");
    std::puts("PASS streaming: first move, repeats, limits, FIFO/overflow, reset, 1,000,000 iterations / zero allocations");
}

static void testProtocol() {
    StaticJsonDocument<CommandProtocol::documentCapacity> doc;
    auto valid = [&](const std::string& input) { return CommandProtocol::parse(doc, input.data(), input.size(), 7, 2000); };
    check(valid("[{\"action\":\"startStreaming\"},{\"action\":\"move\",\"position\":100,\"time\":0,\"replace\":true}]"), "valid batch");
    const char* invalid[] = {
        "[{\"action\":\"move\",\"position\":75",
        "[{\"action\":\"move\",\"position\":75}]",
        "[{\"action\":\"move\",\"position\":-1,\"time\":200}]",
        "[{\"action\":\"move\",\"position\":101,\"time\":200}]",
        "[{\"action\":\"move\",\"position\":50,\"time\":-1}]",
        "[{\"action\":\"move\",\"position\":50,\"time\":120001}]",
        "[{\"action\":\"move\",\"position\":50.5,\"time\":200}]",
        "[{\"action\":\"move\",\"position\":\"50\",\"time\":200}]",
        "[{\"action\":\"move\",\"position\":50,\"time\":200,\"replace\":1}]",
        "[{\"action\":\"stop\"},{\"action\":\"unknown\"}]",
        "[{\"action\":\"home\",\"type\":\"manual\",\"length\":0}]",
        "[{\"action\":\"home\",\"type\":\"sensor\",\"side\":\"wrong\"}]",
        "[{\"action\":\"setSpeed\",\"speed\":true}]",
        "[{\"action\":\"setPattern\",\"pattern\":7}]",
        "[{\"action\":\"configureWebsocket\",\"ssid\":\"x\"}]",
        "[{\"action\":\"stop\"}]junk", "[{\"action\":\"stop\"}][]",
        "[1]", "{}", "[]", "null"
    };
    for (const auto* input : invalid) check(!valid(input), input);
    check(valid("[{\"action\":\"home\",\"type\":\"sensorless\"}]"), "sensorless learns length");
    check(valid("[{\"action\":\"home\",\"type\":\"manual\",\"length\":100}]"), "manual home compatible");
    check(valid("[{\"action\":\"setSpeed\",\"speed\":0.5}]"), "fractional percentage allowed");
    std::string batch = "[";
    for (int i = 0; i < 20; ++i) { if (i) batch += ','; batch += "{\"action\":\"move\",\"position\":50,\"time\":200}"; }
    batch += ']';
    check(valid(batch) && doc.as<JsonArrayConst>().size() == 20, "20 moves no longer exhaust parser");
    StaticJsonDocument<64> small;
    check(!CommandProtocol::parse(small, batch.data(), batch.size(), 7, 2000), "parser OOM rejects whole batch");
    check(!valid(std::string(2049, ' ')), "oversized message rejected");
    const std::string embeddedNull("[{\"action\":\"stop\"}]\0junk", 24);
    check(!valid(embeddedNull), "embedded NUL rejected");
    std::puts("PASS protocol: valid batches, type/range checks, incomplete/oversized/OOM inputs, whole-batch rejection");
}

static void testSerial() {
    SerialFramer framer;
    unsigned int complete = 0, rejected = 0;
    const std::string frame = "[{\"action\":\"configureBluetooth\",\"name\":\"x[}\\\"y\"}]";
    for (char c : frame + "\n" + frame) {
        auto result = framer.feed(c, 10);
        if (result == SerialFramer::Result::Complete) { ++complete; check(std::string(framer.data(), framer.size()) == frame, "quoted brackets preserved"); }
    }
    check(complete == 2, "adjacent/framed arrays");
    for (char c : std::string("[{\"action\":\"move\",")) framer.feed(c, 20);
    check(framer.expire(1020, 1000), "incomplete input times out");
    for (char c : std::string("\"position\":50,\"time\":200}]\n")) check(framer.feed(c, 1021) != SerialFramer::Result::Complete, "late tail never executes");
    for (char c : frame) if (framer.feed(c, 1030) == SerialFramer::Result::Complete) ++complete;
    check(complete == 3, "valid input works after timed-out frame");
    framer.feed('[', 1040);
    for (int i = 0; i < 2100; ++i) if (framer.feed(' ', 1041) == SerialFramer::Result::Rejected) ++rejected;
    if (framer.feed(']', 1042) == SerialFramer::Result::Rejected) ++rejected;
    check(rejected == 1, "oversized frame discarded");
    framer.reset();
    framer.feed('[', UINT32_MAX - 10);
    check(framer.expire(1000, 1000), "frame timeout handles millis rollover");
    std::puts("PASS serial: chunks/adjacent arrays, quoting, timeout and recovery, oversize, clock rollover");
}
#include "CurrentMonitor.h"
static void testCurrentMonitor() {
    StaticJsonDocument<4096> doc;
    auto valid = [&](const std::string& input) { return CommandProtocol::parse(doc, input.data(), input.size(), 7, 2000); };
    CurrentMonitor monitor;
    check(!monitor.sampleDue(1000) && !monitor.reportDue(1000), "current monitor is opt-in");
    monitor.enable(true, UINT32_MAX - 100);
    check(monitor.sampleDue(UINT32_MAX - 100), "first sample due immediately");
    monitor.sample(1000, UINT32_MAX - 100);
    check(!monitor.sampleDue(UINT32_MAX - 95), "ADC sampling bounded to 100 Hz");
    monitor.sample(2000, UINT32_MAX - 90);
    check(monitor.filtered > 1000 && monitor.filtered < 1100, "filter smooths an ADC step");
    check(!monitor.reportDue(UINT32_MAX - 61), "reports limited to 25 Hz");
    check(monitor.reportDue(UINT32_MAX - 60), "40 ms report deadline");
    check(monitor.reportDue(500), "report deadline survives millis rollover");
    monitor.ready = false;
    monitor.sample(2000, 501);
    check(monitor.filtered == 2000, "homing resume resets stale filter history");
    monitor.sample(3000, 1000);
    check(monitor.filtered == 3000, "scheduling gaps reset filter history");
    monitor.enable(false, 1000);
    check(!monitor.sampleDue(2000) && !monitor.reportDue(2000), "turning off stops observations");
    check(valid("[{\"action\":\"monitorCurrent\",\"enabled\":true}]"), "current subscription accepts boolean");
    check(!valid("[{\"action\":\"monitorCurrent\",\"enabled\":1}]"), "current subscription rejects numeric boolean");
    std::puts("PASS current: opt-in, sample/report deadlines, rollover, smoothing and homing/gap recovery");
}
static void testAdaptiveRange() {
    ResistanceWindow w;
    w.add(1,250);w.add(0,749);
    check(!w.ready() && w.drive()==0, "gather one second of valid history at first activation");
    w.add(0,1);check(w.ready() && w.red==250 && w.drive()==1, "exactly 25 percent YES shortens");
    w.add(-1,5000);check(w.ready() && w.red==250 && w.duration==1000 && w.drive()==1,
        "unavailable intervals do not advance or invalidate valid history");
    w.add(0,1);check(w.red==249 && w.drive()==-1, "just below 25 percent YES grows");
    w.add(0,1000);check(w.drive()==-1 && w.red==0, "old YES expires after one second of valid NO");
    countAllocations = true;
    for (unsigned int i=0;i<1000000;++i) w.add(i%2,40);
    countAllocations = false;
    check(w.duration==1000 && w.known==1000 && allocationCount==0, "valid-time window is bounded with zero allocations");
    AdaptiveRange a;
    for(uint32_t t=0;t<=10000;t+=10) a.update(true,t%1000<200?1:0,t,8000,0,10000);
    check(a.scale()==1, "20 percent YES does not shorten the stroke");
    a.reset();
    for(uint32_t t=0;t<1000;t+=10) a.update(true,1,t,8000,0,10000);
    check(a.scale()==1, "initial warmup needs one second of actual YES/NO time");
    a.update(true,1,1000,8000,0,10000);
    const double qualifiedScale=a.scale();
    for(uint32_t t=1010;t<=2000;t+=10) a.update(true,1,t,8000,0,10000);
    check(std::abs(qualifiedScale-a.scale()-0.18)<1e-8 && a.map(8000)==8000,
        "five-second slider removes 18 percent of normal span per valid second without moving the anchor");
    const double before=a.scale();const int beforeLow=a.map(0);
    a.update(true,1,2000,8000,0,10000,1000,12000);
    check(a.scale()==before && a.map(0)==beforeLow, "live slider changes do not jump position or bounds");
    for(uint32_t t=2010;t<=4000;t+=10) a.update(true,1,t,8000,0,10000,1000,12000);
    check(std::abs(a.scale()-0.1)<1e-8 && a.map(0)==7200 && a.map(10000)==8200,
        "persistent resistance reaches 10 percent without leaving original bounds");
    for(uint32_t t=4010;t<=6000;t+=10) a.update(true,1,t,7900,0,10000,1000,12000);
    check(std::abs(a.scale()-0.1)<1e-8, "sustained YES remains at minimum without compounding past it");
    a.update(true,-1,6000,7900,0,10000,1000,12000);
    const double held=a.scale();const auto heldRed=a.window.red;
    for(uint32_t t=6010;t<=11000;t+=10) a.update(true,-1,t,7900,0,10000,1000,12000);
    check(a.scale()==held && a.window.ready() && a.window.red==heldRed,
        "unknown input freezes both geometry and valid history even across a long gap");
    a.update(true,0,11000,7900,0,10000,1000,12000);
    for(uint32_t t=11010;t<=11750;t+=10) a.update(true,0,t,7900,0,10000,1000,12000);
    check(std::abs(a.scale()-0.1)<1e-8 && a.window.red==250,
        "stored YES still qualifies at the exact 25 percent threshold after a gap");
    a.update(true,0,11760,7900,0,10000,1000,12000);
    check(a.scale()>0.1 && a.window.red==240, "valid NO grows as soon as YES falls below 25 percent");
    const double growthStart=a.scale();
    for(uint32_t t=11770;t<=12760;t+=10) a.update(true,0,t,7900,0,10000,1000,12000);
    check(std::abs(a.scale()-growthStart-0.075)<1e-8,
        "twelve-second recovery slider adds 7.5 percent of normal span per valid second");
    // Unknown must freeze recovery too, and known NO resumes immediately using
    // the retained history rather than waiting for another complete window.
    a.update(true,-1,12760,7900,0,10000,1000,12000);
    const double pausedGrowth=a.scale();
    for(uint32_t t=12770;t<=14760;t+=10) a.update(true,-1,t,7900,0,10000,1000,12000);
    check(a.scale()==pausedGrowth && a.window.red==0, "unknown cannot be treated as NO during recovery");
    a.update(true,0,14760,7900,0,10000,1000,12000);
    a.update(true,0,14770,7900,0,10000,1000,12000);
    check(a.scale()>pausedGrowth, "fresh NO resumes growth without an extra history wait");
    const double shareBefore=(7900-a.lower)/(a.upper-a.lower);
    a.update(true,0,14780,7300,0,10000,1000,12000);
    const double shareAfter=(7900-a.lower)/(a.upper-a.lower);
    check(std::abs(shareAfter-shareBefore)>1e-7, "carriage position dynamically anchors recovery");
    for(uint32_t t=14790;t<=16000;t+=10) a.update(true,1,t,7300,0,10000,1000,12000);
    check(std::abs(a.scale()-0.1)<1e-8, "renewed qualifying YES reverses recovery without forcing full range");
    a.update(true,0,16000,7300,0,10000,1000,1000);
    for(uint32_t t=16010;t<=17000;t+=10) a.update(true,0,t,7300,0,10000,1000,1000);
    for(uint32_t t=17010;t<=19000;t+=10) a.tick(t,7300,0,10000);
    const double stopped=a.scale();const auto stoppedRed=a.window.red;
    for(uint32_t t=19010;t<=21000;t+=10) a.tick(t,7300,0,10000);
    check(a.scale()==stopped && a.window.red==stoppedRed && a.window.ready(),
        "missing heartbeats freeze adjustment and preserve valid history after freshness expires");
    a.update(false,-1,21000,7300,0,10000,1000,1000);
    for(uint32_t t=21010;t<=22100;t+=10) a.tick(t,7300,0,10000);
    check(a.scale()==1 && a.map(0)==0 && a.map(10000)==10000, "explicit off restores exact normal bounds at configured rate");
    a.reset();
    for(uint32_t t=0;t<=6000;t+=10) {
        const int phase=t%1000;
        a.update(true,phase<300?1:phase<900?0:-1,t,8000,0,10000,1000,12000);
    }
    check(std::abs(a.scale()-0.1)<1e-8 && a.window.ready(),
        "repeated short unknown gaps no longer block a qualifying resistance pattern");
    a.reset();
    for(uint32_t t=0;t<=10000;t+=10) {
        const int c=t%2000<1000?1500:8500;
        a.update(true,t<7000?1:0,UINT32_MAX-4000+t,c,1000,9000,5000,1000);
        check(a.lower>=1000-1e-6 && a.upper<=9000+1e-6 && a.scale()>=0.1-1e-6 && a.scale()<=1+1e-6,
            "moving anchors and clock rollover preserve minimum span and normal limits");
    }
    check(AdaptiveRange::safeShortening(800,850,1000,900,500,1000)>900,
        "queued pulses and braking distance take precedence without a corrective reversal");
    StaticJsonDocument<4096> doc;
    auto valid = [&](const std::string& input) { return CommandProtocol::parse(doc,input.data(),input.size(),7,2000); };
    check(valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":true,\"detected\":true,\"downMs\":1500,\"upMs\":12000}]"), "typed live timing settings accepted");
    check(valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":true}]"), "unknown input and default timings remain valid");
    check(!valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":true,\"downMs\":999}]"), "too-fast reduction timing rejected");
    check(!valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":true,\"upMs\":\"5000\"}]"), "string timing rejected");
    check(!valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":1}]"), "enabled must be boolean");
    check(!valid("[{\"action\":\"setAdaptiveDepth\",\"enabled\":true,\"detected\":null}]"), "detected rejects null");
    std::puts("PASS adaptive window: last 1 s of valid data, inclusive 25% YES threshold, unknown/gap freeze and resume, exact ramp rates, 10-100% span, moving anchor, stale input, rollover and protocol");
}
int main() { testStreaming(); testProtocol(); testSerial(); testCurrentMonitor(); testAdaptiveRange(); }
