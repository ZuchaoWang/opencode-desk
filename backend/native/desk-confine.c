// desk-confine: runs one program confined to the paths it is given.
//
//   desk-confine [--rx PATH]... [--ro PATH]... [--ro-fd FD]... [--rw PATH]... [--sock PATH]... -- PROGRAM [ARG]...
//   desk-confine --selftest
//   desk-confine --abi
//
// The confinement is Linux Landlock. The program and everything it starts can
// read and list under every --ro path and on every --ro-fd directory, read,
// list and execute under every --rx path, and do anything under every --rw
// path; under every --sock path it can create a socket and remove a file,
// nothing else. Every other path is
// refused, including the /proc entries of other processes, where environments
// live. Where the kernel offers it (ABI 4 and later) the program cannot open a
// TCP connection or bind a TCP port, and (ABI 6 and later) cannot signal a
// process outside this confinement or connect to an abstract Unix socket of
// one. A seccomp filter closes the calls that reach another process's memory or
// descriptors without a path: ptrace, process_vm_readv, process_vm_writev and
// pidfd_getfd, plus io_uring, which runs its calls outside any filter.
//
// A --ro-fd grant is added on the descriptor itself: no path is opened, so a
// symbolic link planted at a replaced name cannot redirect the grant, and the
// descriptor is closed before the program starts.
//
// The program is started only after every restriction holds. When one of them
// cannot be set, the program is not started and the exit status is 125. The
// messages on stderr name no path.
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <netinet/in.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>

// The Landlock uapi. Defined here rather than taken from <linux/landlock.h>
// so the binary builds with old headers; the constants are stable.
#define RULESET_VERSION (1U << 0)
#define RULE_PATH_BENEATH 1
#define FS_EXECUTE (1ULL << 0)
#define FS_WRITE_FILE (1ULL << 1)
#define FS_READ_FILE (1ULL << 2)
#define FS_READ_DIR (1ULL << 3)
#define FS_REMOVE_DIR (1ULL << 4)
#define FS_REMOVE_FILE (1ULL << 5)
#define FS_MAKE_CHAR (1ULL << 6)
#define FS_MAKE_DIR (1ULL << 7)
#define FS_MAKE_REG (1ULL << 8)
#define FS_MAKE_SOCK (1ULL << 9)
#define FS_MAKE_FIFO (1ULL << 10)
#define FS_MAKE_BLOCK (1ULL << 11)
#define FS_MAKE_SYM (1ULL << 12)
#define FS_REFER (1ULL << 13)
#define FS_TRUNCATE (1ULL << 14)
#define FS_IOCTL_DEV (1ULL << 15)
#define NET_BIND_TCP (1ULL << 0)
#define NET_CONNECT_TCP (1ULL << 1)
#define SCOPE_ABSTRACT_UNIX_SOCKET (1ULL << 0)
#define SCOPE_SIGNAL (1ULL << 1)
// The rights a rule may carry on a file; the others belong to directories.
#define FILE_RIGHTS (FS_EXECUTE | FS_WRITE_FILE | FS_READ_FILE | FS_TRUNCATE | FS_IOCTL_DEV)

#define FS_V1                                                                                                  \
  (FS_EXECUTE | FS_WRITE_FILE | FS_READ_FILE | FS_READ_DIR | FS_REMOVE_DIR | FS_REMOVE_FILE | FS_MAKE_CHAR |  \
   FS_MAKE_DIR | FS_MAKE_REG | FS_MAKE_SOCK | FS_MAKE_FIFO | FS_MAKE_BLOCK | FS_MAKE_SYM)

struct ruleset_attr {
  uint64_t handled_access_fs;
  uint64_t handled_access_net;
  uint64_t scoped;
};

struct path_beneath_attr {
  uint64_t allowed_access;
  int32_t parent_fd;
} __attribute__((packed));

#ifndef __NR_landlock_create_ruleset
#define __NR_landlock_create_ruleset 444
#define __NR_landlock_add_rule 445
#define __NR_landlock_restrict_self 446
#endif

#if defined(__x86_64__)
#define AUDIT_ARCH_NATIVE (0x80000000 | 0x40000000 | 62)
#define X32_SYSCALL_BIT 0x40000000
#elif defined(__aarch64__)
#define AUDIT_ARCH_NATIVE (0x80000000 | 0x40000000 | 183)
#else
#error "desk-confine supports x86_64 and aarch64 only"
#endif

// Access modes: 0 stands for "every right the kernel handles".
#define MODE_RW 0
#define MODE_RO (FS_READ_FILE | FS_READ_DIR)
#define MODE_RX (FS_READ_FILE | FS_READ_DIR | FS_EXECUTE)
// Create a socket under a directory and remove a file there: LibreOffice's
// office pipe is created under /tmp by a fixed name, whatever TMPDIR says.
#define MODE_SOCK (FS_MAKE_SOCK | FS_REMOVE_FILE)

struct rule {
  uint64_t access;
  const char *path;
  // Non-negative for a --ro-fd rule: the grant is added on this descriptor
  // itself, and `path` is unused. -1 for a path rule.
  int fd;
};

#define MAX_RULES 64
#define EXIT_CANNOT_CONFINE 125
// The selftest builds "<scratch>/file" and "<scratch>/renamed" from a scratch
// path of at most this many bytes; the arrays leave room for the suffix so the
// compiler can prove the copies fit.
#define SCRATCH_MAX 4096

static long landlock_abi(void) {
  return syscall(__NR_landlock_create_ruleset, NULL, 0, RULESET_VERSION);
}

static uint64_t all_fs_rights(long abi) {
  uint64_t rights = FS_V1;
  if (abi >= 2) rights |= FS_REFER;
  if (abi >= 3) rights |= FS_TRUNCATE;
  if (abi >= 5) rights |= FS_IOCTL_DEV;
  return rights;
}

// Every right the kernel handles is mediated, so nothing is left open by
// omission; the rules then grant what the caller listed.
static int install_seccomp(void) {
  static const long denied[] = {
#ifdef __NR_ptrace
    __NR_ptrace,
#endif
#ifdef __NR_process_vm_readv
    __NR_process_vm_readv,
#endif
#ifdef __NR_process_vm_writev
    __NR_process_vm_writev,
#endif
#ifdef __NR_pidfd_getfd
    __NR_pidfd_getfd,
#endif
#ifdef __NR_kcmp
    __NR_kcmp,
#endif
#ifdef __NR_io_uring_setup
    __NR_io_uring_setup,
#endif
#ifdef __NR_io_uring_enter
    __NR_io_uring_enter,
#endif
#ifdef __NR_io_uring_register
    __NR_io_uring_register,
#endif
#ifdef __NR_userfaultfd
    __NR_userfaultfd,
#endif
#ifdef __NR_bpf
    __NR_bpf,
#endif
#ifdef __NR_perf_event_open
    __NR_perf_event_open,
#endif
#ifdef __NR_open_by_handle_at
    __NR_open_by_handle_at,
#endif
#ifdef __NR_keyctl
    __NR_keyctl,
#endif
#ifdef __NR_add_key
    __NR_add_key,
#endif
#ifdef __NR_request_key
    __NR_request_key,
#endif
#ifdef __NR_unshare
    __NR_unshare,
#endif
#ifdef __NR_setns
    __NR_setns,
#endif
#ifdef __NR_mount
    __NR_mount,
#endif
#ifdef __NR_umount2
    __NR_umount2,
#endif
#ifdef __NR_pivot_root
    __NR_pivot_root,
#endif
#ifdef __NR_chroot
    __NR_chroot,
#endif
#ifdef __NR_fsopen
    __NR_fsopen,
#endif
#ifdef __NR_fsconfig
    __NR_fsconfig,
#endif
#ifdef __NR_fsmount
    __NR_fsmount,
#endif
#ifdef __NR_fspick
    __NR_fspick,
#endif
#ifdef __NR_open_tree
    __NR_open_tree,
#endif
#ifdef __NR_move_mount
    __NR_move_mount,
#endif
#ifdef __NR_mount_setattr
    __NR_mount_setattr,
#endif
#ifdef __NR_init_module
    __NR_init_module,
#endif
#ifdef __NR_finit_module
    __NR_finit_module,
#endif
#ifdef __NR_delete_module
    __NR_delete_module,
#endif
  };
  const size_t count = sizeof(denied) / sizeof(denied[0]);
#ifdef X32_SYSCALL_BIT
  const size_t prefix = 4;
#else
  const size_t prefix = 3;
#endif
  const size_t allow_index = prefix + count;
  const size_t errno_index = allow_index + 1;
  const size_t kill_index = errno_index + 1;
  struct sock_filter *program = calloc(kill_index + 1, sizeof(*program));
  if (program == NULL) return -1;
  // Each instruction is emitted in two statements: an increment and a use of
  // the same variable in one expression are unsequenced, and the jump offsets
  // depend on the value before it.
  size_t at = 0;
  program[at] = (struct sock_filter)BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, arch));
  at++;
  program[at] = (struct sock_filter)BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, AUDIT_ARCH_NATIVE, 0, kill_index - at - 1);
  at++;
  program[at] = (struct sock_filter)BPF_STMT(BPF_LD | BPF_W | BPF_ABS, offsetof(struct seccomp_data, nr));
  at++;
#ifdef X32_SYSCALL_BIT
  // The x32 ABI shares the x86_64 arch value with numbers far above the
  // native ones; none of them may pass.
  program[at] = (struct sock_filter)BPF_JUMP(BPF_JMP | BPF_JGE | BPF_K, X32_SYSCALL_BIT, kill_index - at - 1, 0);
  at++;
#endif
  for (size_t i = 0; i < count; i++) {
    program[at] = (struct sock_filter)BPF_JUMP(BPF_JMP | BPF_JEQ | BPF_K, (uint32_t)denied[i], errno_index - at - 1, 0);
    at++;
  }
  program[at] = (struct sock_filter)BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ALLOW);
  at++;
  program[at] = (struct sock_filter)BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_ERRNO | (EPERM & SECCOMP_RET_DATA));
  at++;
  program[at] = (struct sock_filter)BPF_STMT(BPF_RET | BPF_K, SECCOMP_RET_KILL_PROCESS);
  at++;
  if (at != kill_index + 1) return -1;
  struct sock_fprog fprog = { .len = (unsigned short)at, .filter = program };
  // The caller sets PR_SET_NO_NEW_PRIVS before this filter is installed.
  long result = syscall(__NR_seccomp, SECCOMP_SET_MODE_FILTER, 0, &fprog);
  free(program);
  return result != 0 ? -1 : 0;
}

// Restricts this process. Returns the Landlock ABI, or -1 after a message.
static long restrict_self(const struct rule *rules, size_t count) {
  long abi = landlock_abi();
  if (abi < 0) {
    fprintf(stderr, "desk-confine: Landlock is not available on this host (%s)\n", strerror(errno));
    return -1;
  }
  struct ruleset_attr attr;
  memset(&attr, 0, sizeof(attr));
  size_t size = sizeof(attr.handled_access_fs);
  attr.handled_access_fs = all_fs_rights(abi);
  if (abi >= 4) {
    attr.handled_access_net = NET_BIND_TCP | NET_CONNECT_TCP;
    size = offsetof(struct ruleset_attr, scoped);
  }
  if (abi >= 6) {
    attr.scoped = SCOPE_ABSTRACT_UNIX_SOCKET | SCOPE_SIGNAL;
    size = sizeof(attr);
  }
  int ruleset = (int)syscall(__NR_landlock_create_ruleset, &attr, size, 0);
  if (ruleset < 0) {
    fprintf(stderr, "desk-confine: a ruleset cannot be created (%s)\n", strerror(errno));
    return -1;
  }
  for (size_t i = 0; i < count; i++) {
    int fd;
    struct stat info;
    if (rules[i].fd >= 0) {
      // The grant is added on the descriptor itself: no path lookup, so a
      // symbolic link planted at a replaced name cannot redirect it.
      fd = rules[i].fd;
      if (fstat(fd, &info) != 0) {
        fprintf(stderr, "desk-confine: a granted descriptor cannot be read (%s)\n", strerror(errno));
        close(ruleset);
        return -1;
      }
      if (!S_ISDIR(info.st_mode)) {
        fprintf(stderr, "desk-confine: a granted descriptor is not a directory\n");
        close(ruleset);
        return -1;
      }
    } else {
      fd = open(rules[i].path, O_PATH | O_CLOEXEC);
      if (fd < 0) {
        fprintf(stderr, "desk-confine: a granted path cannot be opened (%s)\n", strerror(errno));
        close(ruleset);
        return -1;
      }
      if (fstat(fd, &info) != 0) {
        fprintf(stderr, "desk-confine: a granted path cannot be read (%s)\n", strerror(errno));
        close(fd);
        close(ruleset);
        return -1;
      }
    }
    struct path_beneath_attr beneath;
    memset(&beneath, 0, sizeof(beneath));
    beneath.allowed_access = rules[i].access == MODE_RW ? all_fs_rights(abi) : rules[i].access;
    // Landlock refuses directory rights on a file.
    if (!S_ISDIR(info.st_mode)) beneath.allowed_access &= FILE_RIGHTS;
    beneath.parent_fd = fd;
    long result = syscall(__NR_landlock_add_rule, ruleset, RULE_PATH_BENEATH, &beneath, 0);
    int saved = errno;
    // For a descriptor rule this is the caller's descriptor: closing it here
    // keeps the confined program from inheriting the granted directory.
    close(fd);
    if (result != 0) {
      fprintf(stderr, "desk-confine: a rule cannot be added (%s)\n", strerror(saved));
      close(ruleset);
      return -1;
    }
  }
  if (prctl(PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0) != 0) {
    fprintf(stderr, "desk-confine: no-new-privileges cannot be set (%s)\n", strerror(errno));
    close(ruleset);
    return -1;
  }
  if (install_seccomp() != 0) {
    fprintf(stderr, "desk-confine: the system-call filter cannot be set (%s)\n", strerror(errno));
    close(ruleset);
    return -1;
  }
  if (syscall(__NR_landlock_restrict_self, ruleset, 0) != 0) {
    fprintf(stderr, "desk-confine: this process cannot be restricted (%s)\n", strerror(errno));
    close(ruleset);
    return -1;
  }
  close(ruleset);
  return abi;
}

// Removes what the selftest created in the scratch directory. The child may
// have stopped anywhere, so every fixed name is tried.
static void clean_selftest(const char *scratch, const char *outside) {
  char path[SCRATCH_MAX + 8];
  unlink(outside);
  snprintf(path, sizeof(path), "%s/file", scratch);
  unlink(path);
  snprintf(path, sizeof(path), "%s/renamed", scratch);
  unlink(path);
  rmdir(scratch);
}

// The child of the selftest: restricts itself, then runs the checks.
static int selftest_child(const char *scratch, const char *outside) {
  struct rule rules[1] = { { MODE_RW, scratch, -1 } };
  long abi = restrict_self(rules, 1);
  if (abi < 0) return 2;
  int failed = 0;
  char path[SCRATCH_MAX + 8];
  int fd;

  snprintf(path, sizeof(path), "%s/file", scratch);
  fd = open(path, O_WRONLY | O_CREAT | O_TRUNC, 0600);
  if (fd < 0) {
    printf("FAILED: write inside the granted directory (%s)\n", strerror(errno));
    failed = 1;
  } else {
    ssize_t ignored = write(fd, "x", 1);
    (void)ignored;
    close(fd);
    printf("ok: write inside the granted directory\n");
  }
  char renamed[SCRATCH_MAX + 9];
  snprintf(renamed, sizeof(renamed), "%s/renamed", scratch);
  if (rename(path, renamed) != 0 || unlink(renamed) != 0) {
    printf("FAILED: rename and remove inside the granted directory (%s)\n", strerror(errno));
    failed = 1;
  } else {
    printf("ok: rename and remove inside the granted directory\n");
  }

  fd = open(outside, O_RDONLY);
  if (fd >= 0) {
    close(fd);
    printf("FAILED: a path outside the granted ones was read\n");
    failed = 1;
  } else if (errno != EACCES) {
    printf("FAILED: a path outside the granted ones: %s\n", strerror(errno));
    failed = 1;
  } else {
    printf("ok: a path outside the granted ones is refused\n");
  }

  fd = open("/proc/self/environ", O_RDONLY);
  if (fd >= 0) {
    close(fd);
    printf("FAILED: a process environment was read\n");
    failed = 1;
  } else if (errno != EACCES) {
    printf("FAILED: a process environment: %s\n", strerror(errno));
    failed = 1;
  } else {
    printf("ok: a process environment is refused\n");
  }

  if (abi >= 4) {
    int sock = socket(AF_INET, SOCK_STREAM | SOCK_CLOEXEC, 0);
    struct sockaddr_in address;
    memset(&address, 0, sizeof(address));
    address.sin_family = AF_INET;
    address.sin_port = htons(9);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    int result = sock < 0 ? -1 : connect(sock, (struct sockaddr *)&address, sizeof(address));
    int saved = errno;
    if (sock >= 0) close(sock);
    if (result == 0 || saved != EACCES) {
      printf("FAILED: a TCP connection: %s\n", result == 0 ? "opened" : strerror(saved));
      failed = 1;
    } else {
      printf("ok: a TCP connection is refused\n");
    }
  } else {
    printf("note: this kernel cannot restrict TCP (Landlock ABI %ld)\n", abi);
  }

  char buffer[1];
  struct iovec local = { .iov_base = buffer, .iov_len = sizeof(buffer) };
  struct iovec remote = { .iov_base = buffer, .iov_len = sizeof(buffer) };
  errno = 0;
  long result = syscall(__NR_process_vm_readv, getpid(), &local, 1, &remote, 1, 0);
  if (result >= 0 || errno != EPERM) {
    printf("FAILED: process_vm_readv is not refused (%s)\n", result >= 0 ? "succeeded" : strerror(errno));
    failed = 1;
  } else {
    printf("ok: reading a process's memory through process_vm_readv is refused\n");
  }

  return failed;
}

// Proves on this host, as this account, that the confinement holds: it is the
// startup check of the backend and a check of the deployment.
static int selftest(void) {
  const char *base = getenv("TMPDIR");
  if (base == NULL || *base == '\0') base = "/tmp";
  char scratch[SCRATCH_MAX];
  snprintf(scratch, sizeof(scratch), "%s/desk-confine-XXXXXX", base);
  if (mkdtemp(scratch) == NULL) {
    fprintf(stderr, "desk-confine: no directory for the selftest (%s)\n", strerror(errno));
    return 1;
  }
  char outside[SCRATCH_MAX + 9];
  snprintf(outside, sizeof(outside), "%s.outside", scratch);
  int fd = open(outside, O_WRONLY | O_CREAT | O_EXCL, 0600);
  if (fd < 0) {
    fprintf(stderr, "desk-confine: no probe file for the selftest (%s)\n", strerror(errno));
    rmdir(scratch);
    return 1;
  }
  ssize_t ignored = write(fd, "x", 1);
  (void)ignored;
  close(fd);
  // Both probes must be readable now, or a refusal later would prove nothing.
  fd = open(outside, O_RDONLY);
  int readable = fd >= 0;
  if (fd >= 0) close(fd);
  fd = open("/proc/self/environ", O_RDONLY);
  int environ_readable = fd >= 0;
  if (fd >= 0) close(fd);
  if (!readable || !environ_readable) {
    fprintf(stderr, "desk-confine: the selftest's probes are not readable before the restriction\n");
    clean_selftest(scratch, outside);
    return 1;
  }
  pid_t child = fork();
  if (child == 0) {
    int failed = selftest_child(scratch, outside);
    fflush(stdout);
    _exit(failed ? 1 : 0);
  }
  if (child < 0) {
    fprintf(stderr, "desk-confine: the selftest cannot start (%s)\n", strerror(errno));
    clean_selftest(scratch, outside);
    return 1;
  }
  int status = 0;
  while (waitpid(child, &status, 0) < 0 && errno == EINTR) {
  }
  clean_selftest(scratch, outside);
  if (!WIFEXITED(status)) {
    fprintf(stderr, "desk-confine: the selftest ended by a signal\n");
    return 1;
  }
  if (WEXITSTATUS(status) == 2) return EXIT_CANNOT_CONFINE;
  return WEXITSTATUS(status) == 0 ? 0 : 1;
}

static int usage(void) {
  fprintf(stderr, "usage: desk-confine [--rx PATH]... [--ro PATH]... [--ro-fd FD]... [--rw PATH]... [--sock PATH]... -- PROGRAM [ARG]...\n"
                  "       desk-confine --selftest | --abi\n");
  return EXIT_CANNOT_CONFINE;
}

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "--abi") == 0) {
    long abi = landlock_abi();
    if (abi < 0) {
      fprintf(stderr, "desk-confine: Landlock is not available on this host (%s)\n", strerror(errno));
      return EXIT_CANNOT_CONFINE;
    }
    printf("%ld\n", abi);
    return 0;
  }
  if (argc == 2 && strcmp(argv[1], "--selftest") == 0) return selftest();

  struct rule rules[MAX_RULES];
  size_t count = 0;
  int at = 1;
  for (; at < argc; at++) {
    if (strcmp(argv[at], "--") == 0) {
      at++;
      break;
    }
    uint64_t access;
    int by_fd = 0;
    if (strcmp(argv[at], "--rx") == 0) {
      access = MODE_RX;
    } else if (strcmp(argv[at], "--ro") == 0) {
      access = MODE_RO;
    } else if (strcmp(argv[at], "--ro-fd") == 0) {
      access = MODE_RO;
      by_fd = 1;
    } else if (strcmp(argv[at], "--rw") == 0) {
      access = MODE_RW;
    } else if (strcmp(argv[at], "--sock") == 0) {
      access = MODE_SOCK;
    } else {
      return usage();
    }
    if (at + 1 >= argc || count == MAX_RULES) return usage();
    at++;
    rules[count].access = access;
    if (by_fd) {
      // A descriptor number: whole decimal digits only, and never negative.
      char *end = NULL;
      long value = strtol(argv[at], &end, 10);
      if (end == argv[at] || *end != '\0' || value < 0 || value > INT_MAX) return usage();
      rules[count].fd = (int)value;
      rules[count].path = NULL;
    } else {
      rules[count].fd = -1;
      rules[count].path = argv[at];
    }
    count++;
  }
  if (at >= argc) return usage();
  if (restrict_self(rules, count) < 0) return EXIT_CANNOT_CONFINE;
  execvp(argv[at], &argv[at]);
  fprintf(stderr, "desk-confine: the program cannot be started (%s)\n", strerror(errno));
  return errno == ENOENT ? 127 : 126;
}
