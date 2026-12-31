package platforms

import (
	"context"
	"encoding/binary"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"meshdepot/internal/crypto"
	"meshdepot/internal/db"
	"meshdepot/internal/platforms/tor"
	"meshdepot/internal/storage"
)

// socksStandIn takes the place of Tor's SOCKS port and connects straight through.
func socksStandIn(t *testing.T) {
	t.Helper()
	listener, failure := net.Listen("tcp", "127.0.0.1:0")
	if failure != nil {
		t.Fatal(failure)
	}
	previous := tor.SocksAddr
	tor.SocksAddr = listener.Addr().String()
	t.Cleanup(func() { listener.Close(); tor.SocksAddr = previous })
	go func() {
		for {
			client, failure := listener.Accept()
			if failure != nil {
				return
			}
			go func() {
				defer client.Close()
				greeting := make([]byte, 2)
				_, _ = io.ReadFull(client, greeting)
				_, _ = io.ReadFull(client, make([]byte, greeting[1]))
				_, _ = client.Write([]byte{5, 0})
				request := make([]byte, 10) // CONNECT to an IPv4 address and port
				if _, failure := io.ReadFull(client, request); failure != nil || request[3] != 1 {
					return
				}
				target, failure := net.DialTCP("tcp", nil, &net.TCPAddr{
					IP: net.IP(request[4:8]), Port: int(binary.BigEndian.Uint16(request[8:])),
				})
				if failure != nil {
					return
				}
				defer target.Close()
				_, _ = client.Write([]byte{5, 0, 0, 1, 0, 0, 0, 0, 0, 0})
				go func() { _, _ = io.Copy(target, client) }()
				_, _ = io.Copy(client, target)
			}()
		}
	}()
}

const (
	listedPart  = `"stls":[{"id":"7","name":"body.stl","folder":"Parts"}]`
	listedPrint = `"slas":[{"id":"9","name":"body.sl1"}],"gcodes":[{"id":"10","name":"body.gcode","folder":"MK4"}]`
	listedPDF   = `"otherFiles":[{"id":"8","name":"Lamp Instructions.pdf","folder":"Instructions"}]`
)

// downloadListed downloads a model with the given file lists. It returns the
// stored names and the file types that were asked for.
func downloadListed(t *testing.T, partAvailable bool, lists ...string) (names, asked []string, failure error) {
	t.Helper()
	socksStandIn(t)
	var server *httptest.Server
	server = httptest.NewServer(http.HandlerFunc(func(writer http.ResponseWriter, request *http.Request) {
		switch request.URL.Path {
		case "/body.stl":
			if !partAvailable {
				writer.WriteHeader(http.StatusForbidden)
				return
			}
			fmt.Fprint(writer, "solid part\n"+strings.Repeat("facet normal 0 0 0\n", 100))
			return
		case "/manual.pdf":
			fmt.Fprint(writer, "%PDF-1.7\n"+strings.Repeat("instructions\n", 100))
			return
		case "/print":
			fmt.Fprint(writer, "; print file\n"+strings.Repeat("G1 X1 Y1\n", 100))
			return
		}
		body, _ := io.ReadAll(request.Body)
		switch query := string(body); {
		case strings.Contains(query, "fileType:stl"):
			asked = append(asked, "stl")
			fmt.Fprintf(writer, `{"data":{"getDownloadLink":{"ok":true,"output":{"link":"%s/body.stl"}}}}`, server.URL)
		case strings.Contains(query, "fileType:sla"), strings.Contains(query, "fileType:gcode"):
			asked = append(asked, "print")
			fmt.Fprintf(writer, `{"data":{"getDownloadLink":{"ok":true,"output":{"link":"%s/print"}}}}`, server.URL)
		case strings.Contains(query, "fileType:other"):
			asked = append(asked, "other")
			fmt.Fprintf(writer, `{"data":{"getDownloadLink":{"ok":true,"output":{"link":"%s/manual.pdf"}}}}`, server.URL)
		case strings.Contains(query, "otherFiles"):
			fmt.Fprintf(writer, `{"data":{"print":{"name":"Lamp",%s}}}`, strings.Join(lists, ","))
		}
	}))
	defer server.Close()
	previous := printablesGraphQL
	printablesGraphQL = server.URL
	defer func() { printablesGraphQL = previous }()

	database, openFailure := db.Open(filepath.Join(t.TempDir(), "documents.db"))
	if openFailure != nil {
		t.Fatal(openFailure)
	}
	defer database.Close()
	if failure := db.InitSchema(database); failure != nil {
		t.Fatal(failure)
	}
	deps := Deps{DB: database, Crypto: crypto.New("test-key"), Tor: tor.New("")}
	owner := Owner{ID: 1, Layout: storage.New(t.TempDir()).User("member")}
	result, failure := Printables{deps}.Download(context.Background(), "https://www.printables.com/model/5", owner, nil)
	for _, file := range result.Files {
		names = append(names, file.Name)
	}
	return names, asked, failure
}

func TestPrintablesPrintFilesAndInstructionsComeWithTheParts(t *testing.T) {
	names, _, failure := downloadListed(t, true, listedPart, listedPrint, listedPDF)
	if failure != nil {
		t.Fatal(failure)
	}
	if want := []string{"Parts/body.stl", "body.sl1", "MK4/body.gcode", "Instructions/Lamp Instructions.pdf"}; !slices.Equal(names, want) {
		t.Errorf("stored %q, want %q", names, want)
	}
}

func TestPrintablesModelOfPrintFilesOnly(t *testing.T) {
	names, _, failure := downloadListed(t, true, listedPrint, listedPDF)
	if failure != nil {
		t.Fatal(failure)
	}
	if want := []string{"body.sl1", "MK4/body.gcode", "Instructions/Lamp Instructions.pdf"}; !slices.Equal(names, want) {
		t.Errorf("stored %q, want %q", names, want)
	}
	if _, _, failure := downloadListed(t, true, listedPDF); failure == nil {
		t.Error("instructions alone were taken for a design")
	}
}

// A version without the parts would replace them on a resync.
func TestPrintablesNothingIsStoredWithoutTheParts(t *testing.T) {
	names, asked, failure := downloadListed(t, false, listedPart, listedPrint, listedPDF)
	if failure == nil || len(names) != 0 {
		t.Errorf("expected a failure, got files %q", names)
	}
	if slices.ContainsFunc(asked, func(fileType string) bool { return fileType != "stl" }) {
		t.Errorf("asked for %q although no part was loaded", asked)
	}
}
