# CODEGEN.md - The Code Generation Guidelines

## Build/Lint/Test Commands

### Python
- Build: `python setup.py build` or `pip install -e .`
- Lint: `flake8` or `pylint`
- Test all: `pytest`
- Test single: `pytest <test-file>`

### MQL5
- Build: Compile using MetaEditor (no standard CLI command)
- Lint: Use MetaEditor code analysis
- Test: Backtest in MetaTrader 5 Strategy Tester

## Code Style Guidelines

### Python

#### Imports
- Use import statements
- Group imports: standard library, third-party, local modules
- Sort imports alphabetically within groups

#### Formatting
- Follow PEP 8
- Use 4 spaces for indentation
- Max line length: 79 characters
- Trailing commas in multi-line structures

#### Types
- Use type hints for function parameters and return types
- Use typing module for complex types

#### Naming Conventions
- Variables/functions: snake_case
- Classes: PascalCase
- Constants: UPPER_SNAKE_CASE
- Files: snake_case.py

#### Error Handling
- Use try/except for operations that may raise exceptions
- Raise specific exception types
- Log errors using logging module

#### General
- Write self-documenting code
- Use meaningful variable names
- Keep functions small and focused

### MQL5

#### Includes
- Use #include for standard libraries and custom headers
- Group includes: standard, third-party, local

#### Formatting
- Use consistent indentation (4 spaces recommended)
- Max line length: 80-120 characters
- Braces on new lines for functions and classes

#### Types
- Use built-in MQL5 types
- Define custom types with typedef or structs

#### Naming Conventions
- Variables/functions: camelCase
- Classes/Types: PascalCase
- Constants: UPPER_SNAKE_CASE
- Files: PascalCase.mq5 or .mqh

#### Error Handling
- Use GetLastError() to check for errors
- Return error codes or use exceptions where applicable
- Log errors using Print() or Alert()

#### General
- Write self-documenting code
- Use meaningful variable names
- Keep functions small and focused

## Codegen Instructions
- Prioritize CPU and memory efficiency above all other concerns
- Use least class dependencies - prefer built-in language features over external libraries
- Implement most efficient solutions - optimize algorithms and data structures for performance
- Minimize memory allocations and garbage collection pressure
- Use in-place operations when possible to reduce memory usage
- Prefer iterative approaches over recursive when recursion depth could be large
- Cache expensive computations when beneficial
- Use appropriate data structures for optimal access patterns (arrays for indexed access, maps for key-value lookups, sets for uniqueness checks)

## Script Invocation Rules

Scripts MUST be invoked with the correct interpreter matching their file extension. Calling a script with the wrong interpreter is a hard error caught by the CI/CD lint stage (stage 0).

### Validation Table

| Extension | Interpreter | Shebang | Invocation |
|---|---|---|---|
| `.sh` | bash | `#!/bin/bash` | `bash script.sh` |
| `.py` | python3 | `#!/usr/bin/env python3` | `python3 script.py` |

### Rules

- Bash scripts (`.sh`): MUST have `#!/bin/bash` shebang, MUST be called with `bash script.sh`, never `python3 script.sh`.
- Python scripts (`.py`): MUST have `#!/usr/bin/env python3` shebang, MUST be called with `python3 script.py`, never `bash script.py`.
- Never call `python3 file.sh` — the shell interpreter will reject Python syntax and vice versa.
- Never call `bash file.py` — bash cannot parse Python.
- CI/CD lint stage (stage 0) catches violations and fails the pipeline before any other stage runs.
