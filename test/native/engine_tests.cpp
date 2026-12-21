#include <StrokeEngine.h>
#include <FastAccelStepper.h>
#include <cstdio>
#include <cstdlib>

static void check(bool condition, const char* description) {
    if (!condition) { std::fprintf(stderr, "FAIL: %s\n", description); std::exit(1); }
}
class TestEngine : public StrokeEngine {
public:
    struct EndIteration {};
    template<class Step> void streamingRun(Step step) {
        static Step* activeStep;
        activeStep = &step;
        delayHook = [] { (*activeStep)(); };
        try { _streaming(); } catch (const EndIteration&) {}
        delayHook = nullptr;
    }
    SemaphoreHandle_t mutex() { return _patternMutex; }
    void loseHomeInReadyState() { _isHomed = false; _state = READY; }
    void streamingTick() {
        struct EndIteration {};
        delayHook = [] { throw EndIteration{}; };
        try { _streaming(); } catch (const EndIteration&) {}
        delayHook = nullptr;
    }
};
static machineGeometry geometry{100, 5};
static motorProperties motor{2000, 100000, 50, true, true, 14, 27, 26};
static int homeResult = -1;
static void onHome(bool success) { homeResult = success ? 1 : 0; }
static void initialize(TestEngine& engine) {
    mockServo = FastAccelStepper();
    engine.begin(&geometry, &motor);
    check(!mockServo.enabled && engine.getState() == UNDEFINED, "boot initializes disabled");
}
static void completeHome(TestEngine& engine) { engine.thisIsHome(25); check(engine.getState() == READY && mockServo.enabled, "manual home ready"); }

int main() {
    TestEngine engine;
    initialize(engine);
    completeHome(engine);
    check(engine.moveToMax(25), "direct move starts from READY");
    mockServo.running = true;
    const auto parkingMoves = mockServo.moveCalls;
    engine.stopMotion();
    check(!mockServo.running && mockServo.enabled && engine.getState() == READY
        && mockServo.moveCalls == parkingMoves,
        "normal stop interrupts direct/post-home parking motion and preserves home");
    check(engine.startStreaming(), "stream starts after home");
    engine.appendToStreaming(50, 200, false);
    check(livePosition->pending() == 1, "stream accepts command");
    engine.disable();
    check(!mockServo.enabled && engine.getState() == UNDEFINED && livePosition->pending() == 0, "disable flushes motion and home");
    engine.appendToStreaming(50, 200, false);
    check(livePosition->pending() == 0, "disabled commands cannot accumulate");
    completeHome(engine);
    check(engine.startStreaming(), "stream can restart");
    engine.appendToStreaming(50, 200, false);
    engine.stopMotion();
    check(engine.getState() == READY && livePosition->pending() == 0, "normal stop clears old targets");
    check(engine.startStreaming(), "stopped stream restarts");
    const auto beforePause = mockServo.moveCalls;
    const auto pausePosition = mockServo.position;
    fakeNow += 10000;
    engine.streamingTick();
    check(engine.getState() == STREAMING && mockServo.enabled && mockServo.moveCalls == beforePause
        && mockServo.position == pausePosition, "ten-second silence holds position without new motion or losing home");
    engine.appendToStreaming(25, 200, false);
    engine.streamingTick();
    check(mockServo.moveCalls == beforePause + 1 && livePosition->pending() == 0,
        "next streamed position executes without rehoming or restarting streaming");
    engine.appendToStreaming(50, 120000, false);
    mockServo.running = true;
    fakeNow += 10000;
    engine.streamingTick();
    check(engine.getState() == STREAMING && mockServo.enabled && livePosition->pending() == 1,
        "silence does not interrupt current motion or discard pending targets");
    mockServo.running = false;

    xSemaphoreTake(engine.mutex(), 0);
    const uint32_t lockStart = millis();
    engine.appendToStreaming(50, 200, false);
    check(uint32_t(millis() - lockStart) == 100 && !mockServo.enabled && engine.getState() == UNDEFINED, "mutex timeout fails disabled");
    xSemaphoreGive(engine.mutex());
    engine.disable();
    completeHome(engine);
    engine.startStreaming();
    mockServo.running = mockServo.stuckStop = true;
    const auto beforeMoves = mockServo.moveCalls;
    const uint32_t stopStart = millis();
    check(!engine.moveToMax(25), "stop fault cannot continue into new motion");
    check(uint32_t(millis() - stopStart) == 1000 && mockServo.moveCalls == beforeMoves && !mockServo.enabled, "stuck driver bounded and no subsequent move");
    mockServo.stuckStop = false;

    TestEngine failedTask;
    initialize(failedTask);
    completeHome(failedTask);
    failNextTask = true;
    check(!failedTask.startStreaming() && failedTask.getState() == UNDEFINED && !mockServo.enabled, "task allocation failure disables motor");
    failedTask.loseHomeInReadyState();
    check(!failedTask.startStreaming() && !failedTask.startPattern(), "ready state alone cannot bypass rehoming after a fault");

    TestEngine homing;
    initialize(homing);
    sensorlessHomeProperties sensor{36, 1};
    const uint32_t homeStart = millis();
    homeResult = -1;
    homing.enableAndSensorlessHome(&sensor, onHome, 25);
    check(homing.isHoming(), "homing active before task starts");
    auto task = tasks[taskCount - 1];
    task.function(task.argument);
    check(!homing.isHoming() && homeResult == 0 && homing.getState() == UNDEFINED && !mockServo.enabled, "sensorless timeout reports failure and disables");
    check(uint32_t(millis() - homeStart) >= STROKE_ENGINE_HOMING_TIMEOUT_MS
        && uint32_t(millis() - homeStart) < STROKE_ENGINE_HOMING_TIMEOUT_MS + 100,
        "homing obeys the configured finite deadline");
    failNextTask = true;
    homeResult = -1;
    homing.enableAndSensorlessHome(&sensor, onHome, 25);
    check(!homing.isHoming() && homeResult == 0 && !mockServo.enabled, "homing creation failure clears active flag");

    // Supervised bench settings must cap an accidentally fast position target
    // as well as direct extension/retraction commands (Gold: 20 steps/mm).
    for (const int benchSpeed : {5, 15}) {
        motor.maxSpeed = float(benchSpeed);
        motor.maxAcceleration = 50;
        motor.stepsPerMillimeter = 20;
        const uint32_t expectedStepSpeed = benchSpeed * 20;
        TestEngine bench;
        initialize(bench);
        bench.thisIsHome(float(benchSpeed));
        check(mockServo.speed == expectedStepSpeed && mockServo.acceleration == 100,
            "bench homing uses configured speed and 5 mm/s squared");
        check(bench.moveToMax(2000) && mockServo.speed == expectedStepSpeed,
            "bench direct extension caps an oversized requested speed");
        check(bench.moveToMin(2000) && mockServo.speed == expectedStepSpeed,
            "bench direct retraction caps an oversized requested speed");
        check(bench.startStreaming(), "bench stream starts");
        bench.appendToStreaming(100, 1, true);
        bench.streamingTick();
        check(mockServo.speed > 0 && mockServo.speed <= expectedStepSpeed
            && mockServo.acceleration > 0 && mockServo.acceleration <= 1000,
            "bench 1 ms full-travel target respects speed and acceleration limits");
        bench.disable();
    }
    geometry = {100, 10};
    motor.maxSpeed = 2000; motor.maxAcceleration = 100000; motor.stepsPerMillimeter = 20;
    TestEngine limits;
    initialize(limits); completeHome(limits);
    check(limits.getMaxDepth() == 80, "10 mm at both ends leaves 80 mm usable from 100 mm rail");
    limits.moveToMin(25);
    check(mockServo.position == 0, "retracted coordinate is 10 mm from physical home");
    limits.moveToMax(25);
    check(mockServo.position == 1600, "extended coordinate is 10 mm from opposite physical end");
    limits.setDepth(64, true); limits.setStroke(48, true); limits.startStreaming();
    for (const int percent : {0, 50, 100}) {
        limits.appendToStreaming(percent, 100, true); limits.streamingTick();
        check(mockServo.position == 320 + percent * 960 / 100,
            "20-80 percent depth range maps funscript endpoints and midpoint within safe travel");
    }
    for (int i = 0; i < 1000; ++i) {
        limits.appendToStreaming(i % 2 ? 100 : 0, 10, true); limits.streamingTick();
        check(mockServo.position >= 320 && mockServo.position <= 1280,
            "fast alternating endpoints remain inside selected range");
    }
    limits.stopMotion(); limits.setDepth(40, true); limits.setStroke(0, true); limits.startStreaming();
    for (const int percent : {0, 100}) {
        limits.appendToStreaming(percent, 100, true); limits.streamingTick();
        check(mockServo.position == 800, "equal min/max holds the selected position");
    }
    limits.disable(); limits.setPhysicalTravel(20);
    check(limits.getMaxDepth() == 80 && !mockServo.enabled && limits.getState() == UNDEFINED,
        "invalid geometry cannot remove both margins");
    TestEngine adaptive;
    initialize(adaptive); completeHome(adaptive);
    adaptive.setDepth(80,true); adaptive.setStroke(80,true); adaptive.startStreaming();
    mockServo.position=800; mockServo.queuedPosition=800; mockServo.holdMoves=true;
    adaptive.appendToStreaming(100,3000,false);
    uint32_t started=0;
    unsigned int adaptiveBeforeMoves=0, lastSpeed=0;
    int targetBeforeGrowth=0;
    // Keep the worker's local motion profile alive across the entire long
    // pulse, as on hardware; restarting _streaming each tick loses that profile.
    adaptive.streamingRun([&] {
        if (!started) {
            check(mockServo.lastTarget==1600, "normal target unchanged before adaptive activation");
            mockServo.position=1280;mockServo.queuedPosition=1280;mockServo.running=true;
            started=fakeNow;adaptiveBeforeMoves=mockServo.moveCalls;lastSpeed=mockServo.speed;
            adaptive.setAdaptiveDepth(true,1,5000,8000);return;
        }
        const uint32_t elapsed=fakeNow-started;
        if (elapsed<=6000) check(mockServo.speed>0 && mockServo.speed<=lastSpeed, "in-flight shortening never accelerates the original move");
        lastSpeed=mockServo.speed;
        if (elapsed==900) check(mockServo.lastTarget==1600 && mockServo.moveCalls==adaptiveBeforeMoves,
            "short red history cannot retarget active stroke");
        if (elapsed==3000) {
            check(mockServo.lastTarget<1600 && mockServo.lastTarget>1400 && mockServo.position==1280,
                "qualified red gradually shortens active target without repositioning");
            check(adaptive.adaptiveScale()>0.63f && adaptive.adaptiveScale()<0.65f && adaptive.resistanceDuty()>0.99f,
                "controller reports gradual scale and one-second YES fraction");
            targetBeforeGrowth=mockServo.lastTarget;
        }
        if (elapsed==6000) {
            check(mockServo.lastTarget<=targetBeforeGrowth && mockServo.position==1280,
                "growth does not extend an in-flight target or chase it beyond its time");
            mockServo.running=false;adaptive.appendToStreaming(0,1000,false);
        }
        if (elapsed==6010) {
            check(mockServo.lastTarget<=1280, "next inward movement adopts expanded range without unexpected reversal");
            throw TestEngine::EndIteration{};
        }
        adaptive.setAdaptiveDepth(true,elapsed<3000?1:0,5000,elapsed<3000?8000:1000);
    });
    adaptive.stopMotion();
    // Alternating native strokes with a 300 ms YES / 600 ms NO / 100 ms
    // unavailable pattern. The old full-valid-window gate never qualified this.
    const float normalMaximum=adaptive.adaptiveMaximumPercent();
    adaptive.startStreaming();mockServo.holdMoves=false;mockServo.running=false;
    const uint32_t waveStart=fakeNow;
    int reducedMinimum=1600,reducedMaximum=0;
    adaptive.streamingRun([&] {
        const uint32_t t=fakeNow-waveStart;
        const unsigned int phase=t%1000;
        const int detected=t<5000?(phase<300?1:phase<900?0:-1):0;
        adaptive.setAdaptiveDepth(true,detected,1000,2000);
        if(t%200==0) adaptive.appendToStreaming((t/200)%2?100:0,200,false);
        if(t>=4000 && t<5000 && t%200==10) {
            reducedMinimum=std::min(reducedMinimum,int(mockServo.lastTarget));
            reducedMaximum=std::max(reducedMaximum,int(mockServo.lastTarget));
        }
        if(t==5000) {
            check(adaptive.adaptiveScale()<=0.1001f && reducedMaximum-reducedMinimum>=155
                && reducedMaximum-reducedMinimum<=165,
                "qualifying YES/NO with brief unknowns maps alternating native targets to 10 percent span");
        }
        if(t==9000) {
            check(adaptive.adaptiveScale()==1 && adaptive.adaptiveMinimumPercent()==0
                && adaptive.adaptiveMaximumPercent()==normalMaximum,
                "sustained NO restores the selected endpoints using the recovery slider");
            throw TestEngine::EndIteration{};
        }
    });
    adaptive.stopMotion();check(adaptive.adaptivePhase()==0 && adaptive.adaptiveScale()==1, "Stop resets adaptive range");
    adaptive.disable();const auto stoppedAdaptive=mockServo.moveCalls;
    adaptive.setAdaptiveDepth(true,1);
    check(mockServo.moveCalls==stoppedAdaptive && adaptive.getState()==UNDEFINED, "adaptive commands cannot enable disabled motor");
    std::puts("PASS engine (mock driver/RTOS): stop/resume, faults, deadlines, speed caps, 10 mm end margins, mapped depth range and 1000 alternating targets");
}
