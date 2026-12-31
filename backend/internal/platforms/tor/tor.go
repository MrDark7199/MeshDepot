// Package tor manages the Tor daemon as a supervised subprocess and provides a
// SOCKS5 HTTP client plus circuit rotation.
package tor

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha1"
	"encoding/hex"
	"fmt"
	"net"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"

	"golang.org/x/net/proxy"

	"meshdepot/internal/safego"
)

// The container shares the host's network stack, so these are host ports: one
// contiguous block with the app (9000) and the Firefox resolver (9001) rather
// than Tor's defaults, which would collide with a Tor already on the machine.
// Set by the deployment, so they can move without a rebuild. SocksAddr is
// exported because the admin health check dials it.
var (
	SocksAddr   = addressFromEnvironment("TOR_SOCKS_ADDR", "")
	controlAddr = addressFromEnvironment("TOR_CONTROL_ADDR", "127.0.0.1:9003")
)

// Enabled reports whether this deployment runs Tor: without a SOCKS address it
// does not, and everything goes out directly.
func Enabled() bool { return SocksAddr != "" }

// addressFromEnvironment counts a value without a port as unset: that is what
// "127.0.0.1:${TOR_SOCKS_PORT-9002}" leaves when the port is emptied in .env.
func addressFromEnvironment(key, fallback string) string {
	value := strings.TrimSpace(os.Getenv(key))
	if _, port, failure := net.SplitHostPort(value); failure != nil || port == "" {
		return fallback
	}
	return value
}

type Supervisor struct {
	binaryPath string
	dataDir    string
	// password authenticates on the control port. Drawn per process rather than
	// written into the source: the port sits on the host's loopback, and a
	// password anyone can read in the repository let every process on the host
	// reconfigure this Tor.
	password       string
	hashedPassword string
}

func New(binaryPath string) *Supervisor {
	if binaryPath == "" {
		binaryPath = "tor"
	}
	password := randomHex(32)
	var salt [8]byte
	if _, failure := rand.Read(salt[:]); failure != nil {
		panic("tor: no system entropy: " + failure.Error())
	}
	return &Supervisor{
		binaryPath:     binaryPath,
		dataDir:        "/tmp/meshdepot-tor",
		password:       password,
		hashedPassword: hashControlPassword(password, salt),
	}
}

// Start runs tor and a watchdog that restarts it on exit, until ctx is cancelled.
// It returns once tor has bootstrapped, or on timeout.
func (supervisor *Supervisor) Start(ctx context.Context) error {
	_ = os.MkdirAll(supervisor.dataDir, 0o700)
	safego.Go("tor-watchdog", func() { supervisor.supervise(ctx) })
	if failure := supervisor.waitBootstrap(30 * time.Second); failure != nil {
		return failure
	}
	return nil
}

func (supervisor *Supervisor) supervise(ctx context.Context) {
	for {
		if ctx.Err() != nil {
			return
		}
		command := exec.CommandContext(ctx, supervisor.binaryPath,
			"--SocksPort", SocksAddr,
			"--ControlPort", controlAddr,
			"--HashedControlPassword", supervisor.hashedPassword,
			"--DataDirectory", supervisor.dataDir,
			"--MaxCircuitDirtiness", "60",
			"--NewCircuitPeriod", "60",
			"--Log", "warn stderr",
		)
		command.Stdout = os.Stderr
		command.Stderr = os.Stderr
		_ = command.Run() // blocks until exit
		if ctx.Err() != nil {
			return
		}
		time.Sleep(2 * time.Second) // backoff before restart
	}
}

func (supervisor *Supervisor) waitBootstrap(timeout time.Duration) error {
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		conn, failure := net.DialTimeout("tcp", SocksAddr, time.Second)
		if failure == nil {
			conn.Close()
			return nil
		}
		time.Sleep(500 * time.Millisecond)
	}
	return fmt.Errorf("tor: SOCKS port %s not reachable after %s", SocksAddr, timeout)
}

func (supervisor *Supervisor) HTTPClient(timeout time.Duration) (*http.Client, error) {
	dialer, failure := proxy.SOCKS5("tcp", SocksAddr, nil, proxy.Direct)
	if failure != nil {
		return nil, failure
	}
	transport := &http.Transport{
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if contextDialer, ok := dialer.(proxy.ContextDialer); ok {
				return contextDialer.DialContext(ctx, network, addr)
			}
			return dialer.Dial(network, addr)
		},
	}
	return &http.Client{Transport: transport, Timeout: timeout}, nil
}

func (supervisor *Supervisor) NewCircuit() error {
	conn, failure := net.DialTimeout("tcp", controlAddr, 3*time.Second)
	if failure != nil {
		return failure
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(3 * time.Second))
	// Each command is sent only after the previous one was accepted, and every
	// answer is read: writing all three blind made a refused password look like a
	// rotation, and the circuit silently never changed.
	reader := bufio.NewReader(conn)
	for _, command := range []string{
		fmt.Sprintf("AUTHENTICATE \"%s\"", supervisor.password),
		"SIGNAL NEWNYM",
	} {
		if _, failure := fmt.Fprintf(conn, "%s\r\n", command); failure != nil {
			return failure
		}
		reply, failure := reader.ReadString('\n')
		if failure != nil {
			return fmt.Errorf("tor: no answer to %s: %w", strings.Fields(command)[0], failure)
		}
		if !strings.HasPrefix(reply, "250") {
			return fmt.Errorf("tor: %s refused: %s", strings.Fields(command)[0], strings.TrimSpace(reply))
		}
	}
	_, _ = fmt.Fprint(conn, "QUIT\r\n")
	return nil
}

func randomHex(byteCount int) string {
	buffer := make([]byte, byteCount)
	if _, failure := rand.Read(buffer); failure != nil {
		panic("tor: no system entropy: " + failure.Error())
	}
	return hex.EncodeToString(buffer)
}

// s2kIndicator is the count byte Tor's --hash-password writes: 96, which
// stands for 65536 bytes of salted input to hash.
const s2kIndicator = 0x60

// hashControlPassword builds what tor --hash-password prints: the OpenPGP
// iterated and salted S2K (RFC 4880, 3.7.1.3) over SHA-1, as
// "16:" + hex(salt, indicator, digest).
func hashControlPassword(password string, salt [8]byte) string {
	count := (16 + (s2kIndicator & 15)) << ((s2kIndicator >> 4) + 6)
	input := append(salt[:], password...)
	hasher := sha1.New()
	for count > 0 {
		if count < len(input) {
			hasher.Write(input[:count])
			break
		}
		hasher.Write(input)
		count -= len(input)
	}
	specifier := append(salt[:], s2kIndicator)
	return "16:" + strings.ToUpper(hex.EncodeToString(specifier)+hex.EncodeToString(hasher.Sum(nil)))
}
