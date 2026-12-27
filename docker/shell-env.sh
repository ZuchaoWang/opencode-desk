# Sourced by every non-interactive bash an OpenCode server starts for a Desk
# user: the supervisor sets BASH_ENV to this file (deploy.md §3.2). It puts
# the account's own nvm and pyenv installations on PATH. Both are seeded from
# the image into the home at first container start, so the versions a user
# installs with them survive a rebuilt container. With neither present this
# file changes nothing.

# pyenv comes without `pyenv init`: the output of that command starts bash
# (to tidy PATH) and pyenv itself (to rehash), BASH_ENV reaches both, and
# each of them would source this file again and start another one. The shims
# and the `pyenv` command on PATH are all that `pyenv install`, `pyenv local`
# and the `python` and `pip` they select need. `pyenv shell` and `pyenv
# activate` need the init and are not set up.

if [ -n "${HOME:-}" ]; then
  if [ -s "$HOME/.nvm/nvm.sh" ]; then
    NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
    export NVM_DIR
    . "$NVM_DIR/nvm.sh"
  fi
  if [ -x "$HOME/.pyenv/bin/pyenv" ]; then
    PYENV_ROOT="${PYENV_ROOT:-$HOME/.pyenv}"
    export PYENV_ROOT
    export PATH="$PYENV_ROOT/shims:$PYENV_ROOT/bin:$PATH"
  fi
fi
