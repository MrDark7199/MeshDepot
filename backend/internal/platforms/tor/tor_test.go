package tor

import (
	"encoding/hex"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

// Reference values printed by tor --hash-password (Tor 0.4.9.11). Reproducing
// them with the same salt proves the format Tor expects.
func TestHashControlPasswordMatchesTorsOwnOutput(t *testing.T) {
	for _, vector := range []struct{ password, want string }{
		{"meshdepot", "16:BB876C3F7060A0B86091273CA091E6A8F162CB4D8167DA7E52A45D675C"},
		{"correct horse", "16:58D37B0AC046E7DA6044FC8D7C86DBCFE1B444986254E2CB3B397A4EFF"},
	} {
		var salt [8]byte
		decoded, failure := hex.DecodeString(vector.want[3:19])
		if failure != nil {
			t.Fatal(failure)
		}
		copy(salt[:], decoded)
		if got := hashControlPassword(vector.password, salt); got != vector.want {
			t.Fatalf("hash of %q is %s, want %s", vector.password, got, vector.want)
		}
	}
}

// Every supervisor gets its own secret: a password written into the source is
// one every process on the host can read and use on the control port.
func TestEverySupervisorHasItsOwnControlPassword(t *testing.T) {
	first, second := New(""), New("")
	if first.password == "" || first.password == second.password {
		t.Fatalf("passwords are %q and %q", first.password, second.password)
	}
	if first.password == "meshdepot" {
		t.Fatal("the old fixed password is still in use")
	}
	if !strings.HasPrefix(first.hashedPassword, "16:") || len(first.hashedPassword) != 3+18+40 {
		t.Fatalf("unexpected hash %q", first.hashedPassword)
	}
}

// Against a real Tor where one is installed: the old NewCircuit wrote its
// commands and never read the answer, so a refused password went unnoticed
// and the circuit never rotated.
func TestNewCircuitAuthenticatesAgainstARealTor(t *testing.T) {
	binary, failure := exec.LookPath("tor")
	if failure != nil {
		t.Skip("no tor binary on PATH")
	}
	listener, failure := net.Listen("tcp", "127.0.0.1:0")
	if failure != nil {
		t.Fatal(failure)
	}
	address := listener.Addr().String()
	listener.Close()

	previous := controlAddr
	controlAddr = address
	t.Cleanup(func() { controlAddr = previous })

	// An empty torrc of our own: Tor refuses /dev/null, and without -f it reads
	// the system's.
	torrc := filepath.Join(t.TempDir(), "torrc")
	if failure := os.WriteFile(torrc, nil, 0o600); failure != nil {
		t.Fatal(failure)
	}
	supervisor := New(binary)
	command := exec.Command(binary, "-f", torrc, "--DisableNetwork", "1", "--SocksPort", "0",
		"--ControlPort", address, "--HashedControlPassword", supervisor.hashedPassword,
		"--DataDirectory", t.TempDir(), "--Log", "err stderr")
	if failure := command.Start(); failure != nil {
		t.Fatal(failure)
	}
	t.Cleanup(func() { _ = command.Process.Kill(); _ = command.Wait() })

	deadline := time.Now().Add(10 * time.Second)
	for {
		connection, dialFailure := net.DialTimeout("tcp", address, 200*time.Millisecond)
		if dialFailure == nil {
			connection.Close()
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("tor's control port never came up: %v", dialFailure)
		}
		time.Sleep(100 * time.Millisecond)
	}

	if failure := supervisor.NewCircuit(); failure != nil {
		t.Fatalf("rotation with the right password failed: %v", failure)
	}
	supervisor.password = "wrong"
	if failure := supervisor.NewCircuit(); failure == nil {
		t.Fatal("a refused password was reported as success")
	}
}
