# astronomical-distances — Project Rules

- Educational astrophysics & atmospheric radiative-transfer simulator in pure HTML, CSS, and JavaScript (zero external frontend libraries), paired with offline Blender Cycles volumetric renders generated on `kuhpc`.
- Pure JS physics modules (`js/*.js`) must run in both browser and Node (`npm test` via `tests/check.js`).
- Offline/HPC Python scripts (`hpc/*.py`) must pass `ruff check --config ruff.toml .` and `python-factory-gate .`, with zero hardcoded host or cluster paths (pass paths via CLI flags or env vars).
