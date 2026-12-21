@echo off
setlocal
call "C:\Program Files (x86)\Microsoft Visual Studio\2019\BuildTools\VC\Auxiliary\Build\vcvars32.bat" >nul
if errorlevel 1 exit /b 1
pushd "%~dp0"
if not exist build mkdir build
cl /nologo /EHsc /std:c++17 /W4 /I stubs /I ..\..\src /I ..\..\lib\StrokeEngine\src /I ..\..\.pio\libdeps\serial\ArduinoJson\src stability_tests.cpp /Fo:build\stability_tests.obj /Fe:build\stability_tests.exe
if errorlevel 1 exit /b 1
build\stability_tests.exe
if errorlevel 1 exit /b 1
cl /nologo /EHsc /std:c++17 /I engine_stubs /I ..\..\lib\StrokeEngine\src engine_tests.cpp ..\..\lib\StrokeEngine\src\StrokeEngine.cpp /Fo:build\ /Fe:build\engine_tests.exe
if errorlevel 1 exit /b 1
build\engine_tests.exe
if errorlevel 1 exit /b 1
cl /nologo /EHsc /std:c++17 /DSTROKE_ENGINE_HOMING_TIMEOUT_MS=120000UL /I engine_stubs /I ..\..\lib\StrokeEngine\src engine_tests.cpp ..\..\lib\StrokeEngine\src\StrokeEngine.cpp /Fo:build\ /Fe:build\bench_deadline_tests.exe
if errorlevel 1 exit /b 1
build\bench_deadline_tests.exe
if errorlevel 1 exit /b 1
cl /nologo /EHsc /std:c++20 /DCOMPILE_BLUETOOTH=0 /DCOMPILE_WEBSOCKET=0 /I engine_stubs /I ..\..\src /I ..\..\lib\StrokeEngine\src /I ..\..\.pio\libdeps\serial\ArduinoJson\src control_tests.cpp ..\..\lib\StrokeEngine\src\StrokeEngine.cpp /Fo:build\ /Fe:build\control_tests.exe
if errorlevel 1 exit /b 1
build\control_tests.exe
if errorlevel 1 exit /b 1
popd
endlocal
