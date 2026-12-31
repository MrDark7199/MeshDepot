package tor

import "testing"

func TestAnAddressWithoutAPortSwitchesTorOff(t *testing.T) {
	for value, want := range map[string]string{
		"": "", " ": "", "127.0.0.1:": "", "127.0.0.1": "", "127.0.0.1:9002": "127.0.0.1:9002",
	} {
		t.Setenv("TOR_SOCKS_ADDR", value)
		if got := addressFromEnvironment("TOR_SOCKS_ADDR", ""); got != want {
			t.Errorf("%q gives %q, want %q", value, got, want)
		}
	}
}
